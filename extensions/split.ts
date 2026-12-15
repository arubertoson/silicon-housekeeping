// Workflow inspired by mitsuhiko/agent-stuff/extensions/split-fork.ts at
// 0865c849befd2021490679f96a8dee58c84ac857. Independently maintained Rex integration;
// Pi's SessionManager owns serialization rather than a local JSONL implementation.
import { SessionManager, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { existsSync, statSync, unlinkSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { SPLIT_CHANNEL, type Placement, type SplitRequest, type SplitResult } from "../support/split.ts";
import { assertResumable, completedSubagents } from "../support/subagent-session.ts";

function rexReply(stdout: string): Record<string, unknown> {
	const reply: unknown = JSON.parse(stdout);
	if (!reply || typeof reply !== "object" || Array.isArray(reply)) throw new Error("Invalid Rex response.");
	return reply as Record<string, unknown>;
}

function invocation(): string[] {
	const executable = process.execPath;
	if (!/^(node|bun)(\.exe)?$/i.test(basename(executable))) return [executable];
	const script = process.argv[1];
	if (!script || !existsSync(script)) throw new Error("Cannot identify the running Pi entry point.");
	return [executable, script];
}

function parseRequest(args: string): SplitRequest {
	const input = args.trim();
	if (!input) return { kind: "fresh" };
	const mode = /^(fresh|fork)(?:\s+([\s\S]*))?$/.exec(input);
	if (mode) return { kind: mode[1] === "fresh" ? "fresh" : "fork", prompt: mode[2]?.trim() };
	// Only the path is JSON-quoted. The rest is one prompt, not shell syntax.
	const session = /^session\s+("(?:[^"\\]|\\.)*")(?:\s+([\s\S]*))?$/.exec(input);
	if (session) {
		const sessionFile: unknown = JSON.parse(session[1]);
		if (typeof sessionFile === "string" && sessionFile.length > 0) {
			return { kind: "session", sessionFile, prompt: session[2]?.trim() };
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
		let placement: Placement = "split";
		return {
			invalidate() {},
			render(width) {
				return [
					theme.bold("Open conversation"),
					...choices.map(({ label }, i) => i === index ? theme.fg("accent", `❯ ${label}`) : `  ${label}`),
					placement === "split" ? "← [Split]   Tab  →" : "←  Split   [Tab] →",
					theme.fg("dim", "↑↓ choose · Enter open · Esc cancel"),
				].map((line) => truncateToWidth(line, width));
			},
			handleInput(data) {
				if (keys.matches(data, "tui.select.cancel")) return done(undefined);
				if (keys.matches(data, "tui.select.confirm")) return done({ kind: choices[index].kind, placement });
				if (keys.matches(data, "tui.select.up")) index = (index + choices.length - 1) % choices.length;
				else if (keys.matches(data, "tui.select.down")) index = (index + 1) % choices.length;
				else if (keys.matches(data, "tui.editor.cursorLeft")) placement = "split";
				else if (keys.matches(data, "tui.editor.cursorRight")) placement = "tab";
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
	pi.on("session_start", () => { generation++; active = true; });
	pi.on("session_shutdown", () => { generation++; active = false; });

	async function split(request: SplitRequest, ctx: ExtensionContext, selectedId?: string): Promise<SplitResult> {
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
			if (opening) return { status: "refused", message: "A split launch is already in progress." };

			const epoch = generation;
			const sessionId = ctx.sessionManager.getSessionId();
			const sourceFile = ctx.sessionManager.getSessionFile();
			const leaf = ctx.sessionManager.getLeafId();
			const cwd = ctx.cwd;
			const kind = request.kind;
			const prompt = request.prompt;
			if (kind === "fork" && (!sourceFile || !leaf || !existsSync(sourceFile))) {
				return { status: "refused", message: "No saved conversation to fork yet. Use /split fresh for a fresh Pi session." };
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
			const tab = request.placement === "tab";
			const check = await pi.exec("rex", ["--autostart=false", "block", "inspect", pane, "--json"], { timeout: 30_000 });
			// Context getters are live. Check generation first: old runtime getters
			// may throw after reload. Never launch work for a replaced session.
			if (epoch !== generation || !active || ctx.sessionManager.getSessionId() !== sessionId) {
				return { status: "refused", message: "The parent session changed before launch.", sessionFile: childFile };
			}
			if (check.code !== 0 || check.killed) {
				throw new Error(check.stderr.trim() || "Cannot locate the invoking Rex block.");
			}
			const { session_id: rexSession, block } = rexReply(check.stdout);
			if (typeof rexSession !== "string" || !/^session:[\w-]+$/.test(rexSession) ||
				!block || typeof block !== "object" || !("block_id" in block) || block.block_id !== pane) {
				throw new Error("Cannot verify the invoking Rex block.");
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
			if (prompt) command.push("--", prompt);
			launchAttempted = true;
			const result = await pi.exec("rex", [
				"--autostart=false", ...(tab ? ["run"] : ["split", "--block", pane]), "--session", rexSession,
				// The WSL server need not have the invoking shell's Pi, Rex or project tools on PATH.
				"--cwd", cwd, "--shell=none", "--env", "PATH", "--json", "--", ...command,
			], { timeout: 30_000 });
			// A lost reply can follow creation. Never retry or remove the fork.
			if (result.code !== 0 || result.killed) throw new Error(result.stderr.trim() || "Rex launch failed.");
			const reply = rexReply(result.stdout);
			const ids = reply.block_ids;
			if (!Array.isArray(ids) || ids.length !== 1 || typeof ids[0] !== "string" || !/^block:[\w-]+$/.test(ids[0]) ||
				ids[0] === pane || (tab ? typeof reply.window_id !== "string" : reply.anchor_id !== pane)) {
				throw new Error("Could not confirm that the Rex block opened.");
			}
			// Return the actual outcome even if ownership changed during launch.
			// UI callers below suppress notices in a replacement parent session.
			return { status: "launched", pane: ids[0], sessionFile: childFile };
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
		if (epoch !== generation || ctx.sessionManager.getSessionId() !== sessionId || result.status === "launched") return;
		const label = request.kind === "fork" ? "Fork" : "Session";
		const retained = result.sessionFile && (request.kind === "fork" || result.status === "uncertain")
			? ` ${label} preserved at ${result.sessionFile}` : "";
		const uncertain = result.status === "uncertain" ? " Launch outcome is uncertain. Do not retry automatically." : "";
		ctx.ui.notify(`${result.message}${uncertain}${retained}`, result.status === "uncertain" ? "error" : "warning");
	}

	for (const placement of ["split", "tab"] as const) {
		const usage = `Usage: /${placement} [fresh|fork] [prompt] | /${placement} session "<session-file>" [prompt]`;
		pi.registerCommand(placement, {
			description: `Open Pi in a new Rex ${placement}. ${usage}`,
			handler: async (args, ctx) => {
				let request: SplitRequest;
				try {
					request = parseRequest(args);
				} catch {
					ctx.ui.notify(usage, "warning");
					return;
				}
				await run({ ...request, placement }, ctx);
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
}
