// Workflow inspired by mitsuhiko/agent-stuff/extensions/split-fork.ts at
// 0865c849befd2021490679f96a8dee58c84ac857. Independently maintained Rex integration;
// Pi's SessionManager owns serialization rather than a local JSONL implementation.
import { SessionManager, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { randomUUID } from "node:crypto";
import { existsSync, statSync, unlinkSync } from "node:fs";
import { basename, delimiter, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import { communication } from "../support/communication.ts";
import { planLaunch } from "../support/rex-sidebar.ts";
import { backgroundName, SPLIT_CHANNEL, type Placement, type SplitDirection, type SplitRequest, type SplitResult } from "../support/split.ts";
import { shortName } from "../support/session-name.ts";
import { assertResumable, completedSubagents } from "../support/subagent-session.ts";

function rexReply(stdout: string): Record<string, unknown> {
	const reply: unknown = JSON.parse(stdout);
	if (!reply || typeof reply !== "object" || Array.isArray(reply)) throw new Error("Invalid Rex response.");
	return reply as Record<string, unknown>;
}

// Detached launchers have no window. Pin the source block explicitly instead
// of falling back to whichever Rex window happens to be focused.
function backgroundPlan(reply: Record<string, unknown>, pane: string) {
	const { session_id: session, block } = reply;
	if (typeof session !== "string" || !/^session:[\w-]+$/.test(session) ||
		!block || typeof block !== "object" || !("block_id" in block) || block.block_id !== pane) {
		throw new Error("Cannot verify the invoking Rex block.");
	}
	return { session, split: undefined, resizes: undefined };
}

function invocation(): string[] {
	const executable = process.execPath;
	if (!/^(node|bun)(\.exe)?$/i.test(basename(executable))) return [executable];
	const script = process.argv[1];
	if (!script || !existsSync(script)) throw new Error("Cannot identify the running Pi entry point.");
	return [executable, script];
}

// A model-initiated fork can happen inside the tool call being copied. Keep
// completed exchanges, but never give the child a dangling tool request.
function forkLeaf(ctx: ExtensionContext) {
	const branch = ctx.sessionManager.getBranch();
	const results = new Set<string>();
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (entry.type !== "message") continue;
		const message = entry.message;
		if (message.role === "toolResult") results.add(message.toolCallId);
		if (message.role !== "assistant") continue;
		if (message.content.some(part => part.type === "toolCall" && !results.has(part.id))) return entry.parentId;
		break;
	}
	return ctx.sessionManager.getLeafId();
}

function isDirection(value: unknown): value is SplitDirection {
	return value === "right" || value === "left" || value === "below" || value === "above";
}

function parseRequest(args: string, command: "split" | "tab"): SplitRequest {
	const input = args.trim();
	if (!input) return { kind: "fresh", placement: command };
	const first = input.split(/\s/, 1)[0];
	const mode = first === "fresh" || first === "fork" ? first : undefined;
	const rest = mode ? input.slice(mode.length).trimStart() : input;
	const direction = rest.split(/\s/, 1)[0];
	if (command === "split" && isDirection(direction)) {
		return { kind: mode ?? "fresh", placement: direction, prompt: rest.slice(direction.length).trimStart() };
	}
	if (mode) {
		return { kind: mode, placement: command, prompt: command === "split" ? rest.replace(/^--\s+/, "") : rest };
	}
	// Only the path is JSON-quoted. The rest is one prompt, not shell syntax.
	const session = /^session\s+("(?:[^"\\]|\\.)*")(?:\s+([\s\S]*))?$/.exec(input);
	if (session) {
		const sessionFile: unknown = JSON.parse(session[1]);
		if (typeof sessionFile === "string" && sessionFile.length > 0) {
			return { kind: "session", placement: command, sessionFile, prompt: session[2]?.trim() };
		}
	}
	throw new Error("Invalid conversation mode.");
}

const choices = [
	{ kind: "fork", label: "Fork current conversation" },
	{ kind: "fresh", label: "Fresh conversation" },
	{ kind: "session", label: "Resume existing conversation" },
	{ kind: "subagent", label: "Continue completed subagent" },
] as const;

interface Selection {
	kind: typeof choices[number]["kind"];
	placement: Placement;
}

function chooseConversation(ctx: ExtensionContext): Promise<Selection | undefined> {
	return ctx.ui.custom<Selection | undefined>((tui, theme, keys, done) => {
		let index = 0;
		const placements = [["split", "Sidebar"], ["tab", "Tab"]] as const;
		let column = 0;
		return {
			invalidate() {},
			render(width) {
				return [
					theme.bold("Open conversation"),
					...choices.map(({ label }, i) => i === index ? theme.fg("accent", `❯ ${label}`) : `  ${label}`),
					`← ${placements.map(([, label], i) => i === column ? `[${label}]` : label).join("  ")} →`,
					theme.fg("dim", "↑↓ choose · Enter open · Esc cancel"),
				].map((line) => truncateToWidth(line, width));
			},
			handleInput(data) {
				if (keys.matches(data, "tui.select.cancel")) return done(undefined);
				if (keys.matches(data, "tui.select.confirm")) return done({ kind: choices[index].kind, placement: placements[column][0] });
				if (keys.matches(data, "tui.select.up")) index = (index + choices.length - 1) % choices.length;
				else if (keys.matches(data, "tui.select.down")) index = (index + 1) % choices.length;
				else if (keys.matches(data, "tui.editor.cursorLeft")) column = (column + placements.length - 1) % placements.length;
				else if (keys.matches(data, "tui.editor.cursorRight")) column = (column + 1) % placements.length;
				else return;
				tui.requestRender();
			},
		};
	});
}

async function savedConversations(ctx: ExtensionContext) {
	const manager = ctx.sessionManager;
	const id = manager.getSessionId();
	const sessions = await SessionManager.list(ctx.cwd, manager.getSessionDir() || undefined);
	return sessions.filter((session) => session.id !== id).map((session) => ({
		label: session.name || session.firstMessage || session.id,
		file: session.path,
		id: session.id,
	}));
}

export default function splitExtension(pi: ExtensionAPI): void {
	let generation = 0;
	let active = false;
	let opening = false;
	pi.on("session_start", (_event, ctx) => {
		generation++;
		active = true;
		if (ctx.mode !== "tui" || !process.env.REX_BLOCK) return;
		pi.registerTool({
			name: "agent_launch", label: "Launch Pi",
			description: "Only when asked, launch an independent interactive Pi in this checkout. Split and tab take focus; background does not. Fresh starts empty; fork copies the branch. Ask the child to send findings to parent if requested. No automatic report. Never repeat an uncertain launch.",
			promptSnippet: "Launch Pi in a split, tab, or background workspace",
			promptGuidelines: ["When asked to launch Pi, use agent_launch instead of running pi or rex through Bash."],
			parameters: Type.Object({
				kind: Type.Union([Type.Literal("fresh"), Type.Literal("fork")]),
				placement: Type.Union([Type.Literal("split"), Type.Literal("tab"), Type.Literal("background")]),
				prompt: Type.String({ pattern: "\\S" }),
			}),
			executionMode: "sequential",
			async execute(_id, { kind, prompt, placement }, signal, _update, toolCtx) {
				const result = await split({ kind, prompt, placement }, toolCtx, undefined, signal);
				const recipient = result.status === "launched" && result.background?.recipient;
				const text = outcome(result, kind) + (recipient ? ` Inbox: ${recipient}` : "");
				return { content: [{ type: "text", text }], details: result };
			},
		});
	});
	pi.on("session_shutdown", () => { generation++; active = false; });

	async function split(request: SplitRequest, ctx: ExtensionContext, selectedId?: string, signal?: AbortSignal): Promise<SplitResult> {
		let locked = false;
		let launchAttempted = false;
		let childFile: string | undefined;
		let ownedForkFile: string | undefined;
		try {
			if (!active) return { status: "refused", message: "The split session is no longer active." };
			if (ctx.mode !== "tui") {
				return { status: "refused", message: "Opening a conversation requires interactive Pi inside Rex." };
			}
			const pane = process.env.REX_BLOCK;
			if (!pane || !/^block:[\w-]+$/.test(pane)) {
				return { status: "refused", message: "Opening a conversation requires a Rex block." };
			}
			if (opening) return { status: "refused", message: "A Pi launch is already in progress." };

			const epoch = generation;
			const sessionId = ctx.sessionManager.getSessionId();
			const sourceFile = ctx.sessionManager.getSessionFile();
			const background = request.placement === "background";
			if (background && (request.kind === "session" || !request.prompt?.trim())) {
				throw new Error("Usage: /background fresh|fork <prompt>");
			}
			const leaf = request.kind === "fork" ? forkLeaf(ctx) : undefined;
			const cwd = ctx.cwd;
			const kind = request.kind;
			const prompt = request.prompt;
			if (kind === "fork" && (!sourceFile || !leaf || !existsSync(sourceFile))) {
				return { status: "refused", message: "No saved conversation to fork yet. Choose fresh instead." };
			}
			if (kind === "session") {
				if (!request.sessionFile) throw new Error("A prepared session file is required.");
				childFile = resolve(cwd, request.sessionFile);
			} else if (kind !== "fresh" && kind !== "fork") {
				throw new Error("Unknown split mode.");
			}

			opening = true;
			locked = true;
			const command = invocation();
			// Snapshot the live selection before Rex inspection. Resumes use the saved selection.
			if (kind !== "session") {
				const model = ctx.model;
				if (model) command.push("--provider", model.provider, "--model", model.id, "--thinking", pi.getThinkingLevel());
			}
			signal?.throwIfAborted();
			const inspect = background ? ["block", "inspect", pane] : ["window", "inspect"];
			const check = await pi.exec("rex", ["--autostart=false", ...inspect, "--json"], { timeout: 30_000 });
			// Context getters are live. Check generation first: old runtime getters
			// may throw after reload. Never launch work for a replaced session.
			if (epoch !== generation || !active || ctx.sessionManager.getSessionId() !== sessionId) {
				return { status: "refused", message: "The parent session changed before launch.", sessionFile: childFile };
			}
			if (check.code !== 0 || check.killed) {
				throw new Error(check.stderr.trim() || "Cannot locate the invoking Rex block.");
			}
			signal?.throwIfAborted();
			const link = communication(pi, sessionId);
			const parent = kind === "session" ? undefined : link?.address;
			if (prompt && !link) throw new Error("Launching with a prompt requires a connected Pi inbox.");
			const source = rexReply(check.stdout);
			const { session: rexSession, split: target, resizes } = background
				? backgroundPlan(source, pane) : planLaunch(source, pane, request.placement === "tab");
			if (target && isDirection(request.placement)) {
				const next = target.direction === "horizontal" ? "right" : "below";
				if (request.placement !== next) throw new Error(`The next sidebar pane opens ${next}. Use /split or /tab.`);
			}

			if (childFile) {
				const child = statSync(childFile);
				if (!child.isFile()) throw new Error("The prepared session path is not a file.");
				if (sourceFile && existsSync(sourceFile)) {
					const parent = statSync(sourceFile);
					if (child.dev === parent.dev && child.ino === parent.ino) {
						throw new Error("Cannot open the active parent session as a child. Use /split fork.");
					}
				}
				assertResumable(childFile, selectedId);
			} else if (kind === "fork") {
				// A separate manager owns serialization; the parent manager is not
				// branched. The captured leaf excludes later parent messages.
				if (!sourceFile || !leaf) throw new Error("The source conversation is unavailable.");
				const snapshot = SessionManager.open(sourceFile, dirname(sourceFile), cwd);
				ownedForkFile = snapshot.createBranchedSession(leaf);
				childFile = ownedForkFile;
				if (!childFile || !existsSync(childFile)) throw new Error("Pi could not persist the forked conversation.");
			}
			if (childFile) command.push("--session", childFile);
			// Bare --env PATH copies the Rex subprocess environment, which can include
			// repeated shell paths. Bound nested launches while keeping lookup order.
			const path = process.env.PATH;
			const searchPath = path === undefined ? undefined : [...new Set(path.split(delimiter))].join(delimiter);
			// The marker is advertised for discovery; the ticket is never advertised.
			const marker = prompt ? randomUUID() : undefined;
			const ticket = prompt ? randomUUID() : undefined;
			const title = background && marker ? shortName(backgroundName(marker, prompt))
				: request.kind === "fresh" && request.title ? shortName(request.title) : undefined;
			const env = { PATH: searchPath, PI_AGENT_PARENT: parent, PI_AGENT_LAUNCH: marker, PI_AGENT_TICKET: ticket,
				PI_SESSION_TITLE: background && marker ? backgroundName(marker) : title,
				PI_SESSION_FORK: kind === "fork" ? "1" : undefined };
			const block = { flavor: "com.superlogical.terminal.shell", options: { cwd, shell: "none", command, env } };
			const args = background ? ["api", "call", "session.new_block", JSON.stringify({
				session_id: rexSession, idempotency_key: marker, ...block,
			})] : target ? ["api", "call", "session.new_split", JSON.stringify({
				session_id: rexSession, ...target, side: "after", focus: true,
				layout: { block },
			})] : [
				"run", "--session", rexSession, "--cwd", cwd, "--shell=none",
				...Object.entries(env).flatMap(([key, value]) => value === undefined ? [] : ["--env", `${key}=${value}`]),
				"--json", "--", ...command,
			];
			launchAttempted = true;
			const result = await pi.exec("rex", ["--autostart=false", ...args], { timeout: 30_000 });
			// A lost reply can follow creation. Never retry or remove the fork.
			if (result.code !== 0 || result.killed) throw new Error(result.stderr.trim() || "Rex launch failed.");
			const reply = rexReply(result.stdout);
			const ids = background ? [reply.block_id] : reply.block_ids;
			if (!Array.isArray(ids) || ids.length !== 1 || typeof ids[0] !== "string" || !/^block:[\w-]+$/.test(ids[0]) ||
				ids[0] === pane || (!background && (target ? reply.anchor_id !== target.anchor_id : typeof reply.window_id !== "string"))) {
				throw new Error("Could not confirm that the Rex block opened.");
			}
			// Creation is confirmed. A resize failure must not turn it into a failed launch.
			let warning: string | undefined;
			for (const resize of resizes ?? []) {
				const resized = await pi.exec("rex", ["--autostart=false", "api", "call", "session.resize_pane",
					JSON.stringify({ session_id: rexSession, direction: "vertical", ...resize }),
				], { timeout: 5000 }).catch(() => undefined);
				if (!resized || resized.code !== 0 || resized.killed) {
					warning = "Opened the pane but could not equalize sidebar heights.";
					break;
				}
			}
			if (prompt && marker && ticket && link) {
				const block = ids[0];
				const [peer] = await link.peers(signal, { marker, block }).catch(() => []);
				const sent = peer && epoch === generation && active && !signal?.aborted
					? await link.sendPrompt(peer.to, { ticket, message: prompt, title }, signal).catch(() => "uncertain")
					: undefined;
				if (sent !== "received") {
					const reason = !peer ? "Pi readiness is unconfirmed" : sent === "uncertain"
						? "prompt delivery is unconfirmed" : "the prompt was not accepted";
					const where = background ? `Alt+W for ${backgroundName(marker)}` : "the new Pi";
					warning = `Rex created ${block} but ${reason}. Check ${where}. Do not retry automatically.`;
				}
				const child = background && title ? { name: title, recipient: peer?.to } : undefined;
				return { status: "launched", pane: block, sessionFile: childFile, background: child, warning };
			}
			// Return the actual outcome even if ownership changed during launch.
			// UI callers below suppress notices in a replacement parent session.
			return { status: "launched", pane: ids[0], sessionFile: childFile, warning };
		} catch (error) {
			let message = error instanceof Error ? error.message : String(error);
			if (!launchAttempted && ownedForkFile) {
				try {
					if (existsSync(ownedForkFile)) unlinkSync(ownedForkFile);
					childFile = undefined;
				} catch (cleanupError) {
					message += ` Fork cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`;
				}
			}
			return { status: launchAttempted ? "uncertain" : "refused", message, sessionFile: childFile };
		} finally {
			if (locked) opening = false;
		}
	}

	// The bus is Pi's supported inter-extension boundary. Lookup is synchronous;
	// the caller awaits split's promise directly, not an async event handler.
	pi.events.on(SPLIT_CHANNEL, (receive) => {
		if (typeof receive === "function") receive(split);
	});

	async function run(request: SplitRequest, ctx: ExtensionContext, selectedId?: string): Promise<void> {
		const epoch = generation;
		const sessionId = ctx.sessionManager.getSessionId();
		const result = await split(request, ctx, selectedId);
		if (epoch !== generation || ctx.sessionManager.getSessionId() !== sessionId) return;
		if (result.status === "launched" && !result.warning && !result.background) return;
		const severity = result.status === "launched" && !result.warning ? "info" : "warning";
		ctx.ui.notify(outcome(result, request.kind), result.status === "uncertain" ? "error" : severity);
	}

	function outcome(result: SplitResult, kind: SplitRequest["kind"]) {
		if (result.status === "launched") {
			if (result.warning) return result.warning;
			return result.background ? `Pi ready. Visit ${result.background.name} with Alt+W.` : "Pi ready.";
		}
		const label = kind === "fork" ? "Fork" : "Session";
		const retained = result.sessionFile && (kind === "fork" || result.status === "uncertain")
			? ` ${label} preserved at ${result.sessionFile}` : "";
		const uncertain = result.status === "uncertain" ? " Launch outcome is uncertain. Check Alt+W. Do not retry automatically." : "";
		return `${result.message}${uncertain}${retained}`;
	}

	async function hide(ctx: ExtensionContext) {
		const pane = process.env.REX_BLOCK;
		if (!active || ctx.mode !== "tui" || !pane || !/^block:[\w-]+$/.test(pane)) {
			return ctx.ui.notify("/hide requires interactive Pi inside Rex.", "warning");
		}
		const epoch = generation;
		const script = fileURLToPath(new URL("../support/pi_hide.lua", import.meta.url));
		const result = await pi.exec("rex", ["--autostart=false", "do", "-b", pane, script,
			`pane=${pane}`, `pid=${process.pid}`], { timeout: 5000 }).catch(() => undefined);
		if (epoch !== generation) return;
		const reply = result && !result.killed && result.code === 0 ? result.stdout.trim() : "";
		if (reply !== "detached") ctx.ui.notify(reply || "Could not confirm hide. Check Alt+W before retrying.", "warning");
	}

	const hideDescription = "Hide this running Pi in Rex. Visit again with Alt+W.";
	pi.registerShortcut("alt+h", { description: hideDescription, handler: hide });
	pi.registerCommand("hide", {
		description: hideDescription,
		async handler(args, ctx) {
			if (args.trim()) return ctx.ui.notify("Usage: /hide", "warning");
			await hide(ctx);
		},
	});

	pi.registerCommand("background", {
		description: "Launch an independent Pi without taking focus: /background fresh|fork <prompt>",
		async handler(args, ctx) {
			const match = /^(fresh|fork)\s+([\s\S]+)$/.exec(args.trim());
			if (!match) return ctx.ui.notify("Usage: /background fresh|fork <prompt>", "warning");
			await run({ kind: match[1] === "fork" ? "fork" : "fresh", placement: "background", prompt: match[2] }, ctx);
		},
	});

	for (const placement of ["split", "tab"] as const) {
		const direction = placement === "split" ? " [right|below]" : "";
		const usage = `Usage: /${placement} [fresh|fork]${direction} [prompt] | /${placement} session "<session-file>" [prompt]`;
		pi.registerCommand(placement, {
			description: `Open Pi in a new Rex ${placement}. ${usage}`,
			handler: async (args, ctx) => {
				let request: SplitRequest;
				try {
					request = parseRequest(args, placement);
				} catch {
					ctx.ui.notify(usage, "warning");
					return;
				}
				await run(request, ctx);
			},
		});
	}
	pi.registerCommand("open", {
		description: "Choose a conversation to open in a Rex split or tab",
		async handler(_args, ctx) {
			if (ctx.mode !== "tui") return ctx.ui.notify("/open requires interactive Pi.", "warning");
			const epoch = generation;
			const id = ctx.sessionManager.getSessionId();
			const current = () => epoch === generation && active && id === ctx.sessionManager.getSessionId();
			const choice = await chooseConversation(ctx);
			if (!choice || !current()) return;
			if (choice.kind === "fresh" || choice.kind === "fork") return run({ kind: choice.kind, placement: choice.placement }, ctx);

			const children = choice.kind === "subagent";
			const conversations = await (children ? completedSubagents(ctx.sessionManager) : savedConversations(ctx));
			if (!current()) return;
			if (!conversations.length) return ctx.ui.notify(children ? "No completed subagents in this conversation." : "No other saved conversations in this project.", "info");
			const labels = conversations.map(({ label }, i) =>
				`${i + 1}. ${label.replace(/[\x00-\x1f\x7f-\x9f\s]+/g, " ").trim().slice(0, 120)}`);
			const selected = await ctx.ui.select(children ? "Continue completed subagent" : "Resume conversation", labels);
			if (!selected || !current()) return;
			const conversation = conversations[labels.indexOf(selected)];
			if (conversation) await run({ kind: "session", sessionFile: conversation.file, placement: choice.placement }, ctx, conversation.id);
		},
	});
	pi.registerShortcut("alt+o", {
		description: "Open a fresh Pi conversation in a new Rex pane",
		handler: (ctx) => run({ kind: "fresh" }, ctx),
	});
	pi.registerShortcut("alt+shift+o", {
		description: "Fork this conversation into a new Rex pane",
		handler: (ctx) => run({ kind: "fork" }, ctx),
	});
	pi.registerShortcut("alt+t", {
		description: "Open a fresh Pi conversation in a new Rex tab",
		handler: (ctx) => run({ kind: "fresh", placement: "tab" }, ctx),
	});
	pi.registerShortcut("alt+shift+t", {
		description: "Fork this conversation into a new Rex tab",
		handler: (ctx) => run({ kind: "fork", placement: "tab" }, ctx),
	});
}
