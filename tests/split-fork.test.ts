import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
	type ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import { Check } from "typebox/value";
import { afterEach, describe, expect, it, vi } from "vitest";
import splitExtension from "../extensions/split.ts";
import { COMMUNICATION } from "../support/communication.ts";
import { listPeers, sendPrompt } from "../support/agent-mail.ts";
import { SUBAGENT_OWNER } from "../support/subagent-session.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const dispose of cleanup.splice(0).reverse()) dispose();
	vi.unstubAllEnvs();
});

async function harness(scenario = "ok", saved = true) {
	const root = mkdtempSync(join(tmpdir(), "pi-split-fork-"));
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const cwd = join(root, "project with 'spaces");
	const bin = join(root, "bin");
	mkdirSync(cwd);
	mkdirSync(bin);
	writeFileSync(join(root, "scenario"), scenario);
	// Only process launch is substituted; Pi loads the extension and serializes real sessions.
	writeFileSync(join(bin, "rex"), `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const root = process.env.FORK_TEST_ROOT;
const args = process.argv.slice(2);
fs.appendFileSync(path.join(root, "calls.jsonl"), JSON.stringify(args) + "\\n");
const scenario = fs.readFileSync(path.join(root, "scenario"), "utf8");
if (args[0] !== "--autostart=false") process.exit(2);
if (args[1] === "window" && args[2] === "inspect") {
	if (scenario === "gone") { console.error("missing block"); process.exit(1); }
	const file = path.join(root, "layout");
	const layout = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { block_id: "block:source" };
	console.log(JSON.stringify({ session_id: "session:project", layers: [{ kind: "tiled", layout }] }));
	if (scenario === "hold") {
		fs.writeFileSync(path.join(root, "checking"), "");
		const timer = setInterval(() => {
			if (fs.existsSync(path.join(root, "release"))) { clearInterval(timer); process.exit(0); }
		}, 5);
		setTimeout(() => process.exit(1), 3000).unref();
	}
} else if (args[1] === "block" && args[2] === "inspect") {
	console.log(JSON.stringify({ session_id: "session:project", block: { block_id: "block:source" } }));
} else if (args[1] === "do") {
	// An unrelated Pi answering discovery must not confirm this launch.
	console.log(JSON.stringify({ block: scenario === "ready" ? "block:child" : "block:other", client: "client:other", registration: "a".repeat(36), project: "test", conversation: "test" }));
} else if (args[3] === "client.perform") {
	const request = JSON.parse(fs.readFileSync(0, "utf8"));
	fs.writeFileSync(path.join(root, "delivered.json"), JSON.stringify(request));
	console.log(JSON.stringify({ performed_by: request.client_id, result: { received: true } }));
} else if (args[1] === "api" || args[1] === "run") {
	if (scenario === "unknown") { console.error("placement failed after launch"); process.exit(1); }
	const anchor_id = args[1] === "api" ? JSON.parse(args.at(-1)).anchor_id : undefined;
	console.log(JSON.stringify(args[3] === "session.new_block" ? { block_id: "block:child" } :
		{ block_ids: ["block:child"], anchor_id, window_id: "window:tab" }));
} else { process.exit(1); }
`, { mode: 0o755 });
	vi.stubEnv("FORK_TEST_ROOT", root);
	vi.stubEnv("PI_CODING_AGENT_DIR", root);
	vi.stubEnv("PATH", `${bin}:${process.env.PATH}:${bin}`);
	vi.stubEnv("REX_BLOCK", "block:source");

	const manager = saved ? SessionManager.create(cwd, join(root, "sessions")) : SessionManager.inMemory(cwd);
	manager.appendModelChange("split-test", "local");
	const first = manager.appendMessage({ role: "user", content: "Shared context", timestamp: 1 });
	const leaf = manager.appendMessage({ role: "user", content: "Selected branch", timestamp: 2 });
	manager.appendLabelChange(first, "shared");
	manager.branch(first);
	manager.appendMessage({ role: "user", content: "Abandoned alternative", timestamp: 3 });
	manager.branch(leaf);

	const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
	const modelRuntime = await ModelRuntime.create({
		authPath: join(root, "auth.json"), modelsPath: null, modelsStorePath: join(root, "models-store.json"), refreshOnCreate: false,
	});
	modelRuntime.registerProvider("split-test", {
		api: "openai-completions", baseUrl: "http://127.0.0.1:1/v1", apiKey: "offline",
		models: [{ id: "local", name: "Offline", reasoning: false, input: ["text"], contextWindow: 100_000, maxTokens: 1000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
	});
	const loader = new DefaultResourceLoader({
		cwd, agentDir: root, settingsManager,
		noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true,
		extensionFactories: [splitExtension, (pi) => {
			pi.events.on(COMMUNICATION, receive => {
				const address = "client:source/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
				if (typeof receive === "function") receive(manager.getSessionId(), { address, peers: listPeers.bind(null, address), sendPrompt });
			});
		}],
	});
	await loader.reload();
	const { session } = await createAgentSession({
		cwd, agentDir: root, modelRuntime, settingsManager, resourceLoader: loader, sessionManager: manager,
		model: modelRuntime.getModel("split-test", "local")!, thinkingLevel: "off", noTools: "all",
	});
	cleanup.push(() => session.dispose());
	const notices: { message: string; type?: string }[] = [];
	const errors: string[] = [];
	const options: string[][] = [];
	const custom = vi.fn();
	const ui: Partial<ExtensionUIContext> = {
		custom,
		select: async (_title, labels) => { options.push(labels); return labels[0]; },
		notify: (message, type) => { notices.push({ message, type }); },
	};
	await session.bindExtensions({
		mode: "tui",
		uiContext: ui as ExtensionUIContext,
		onError: (error) => errors.push(error.error),
	});
	const shortcut = session.extensionRunner.getShortcuts({}).get("alt+shift+o");
	expect(shortcut).toBeDefined();
	return {
		root, cwd, manager, session, notices, errors, options, custom,
		files: () => saved ? readdirSync(join(root, "sessions")).filter((name) => name.endsWith(".jsonl")) : [],
		calls: (): string[][] => {
			try { return readFileSync(join(root, "calls.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)); }
			catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
		},
		shortcut: () => shortcut!.handler(session.extensionRunner.createContext()),
	};
}

describe("Rex conversations through Pi's real extension runtime", () => {
	it("Alt+Shift+O snapshots only the selected branch without changing the parent", async () => {
		const h = await harness();
		const file = h.manager.getSessionFile()!;
		const before = readFileSync(file, "utf8");
		const id = h.manager.getSessionId();
		const leaf = h.manager.getLeafId();
		await h.shortcut();
		expect(h.errors).toEqual([]);
		expect(h.calls()[0]).toEqual(["--autostart=false", "window", "inspect", "--json"]);
		const launch = h.calls()[1];
		expect(launch.slice(0, -1)).toEqual(["--autostart=false", "api", "call", "session.new_split"]);
		const request = JSON.parse(launch.at(-1)!);
		expect(request).toMatchObject({
			session_id: "session:project", anchor_id: "block:source", direction: "horizontal", ratio: 0.6,
			side: "after", focus: true, layout: { block: { options: { cwd: h.cwd, shell: "none" } } },
		});
		const { command, env } = request.layout.block.options;
		expect(command[0]).toBe(process.execPath);
		expect(command.slice(2, 8)).toEqual(["--provider", "split-test", "--model", "local", "--thinking", "off"]);
		const paths = env.PATH.split(":");
		expect(paths[0]).toBe(join(h.root, "bin"));
		expect(paths).toHaveLength(new Set(paths).size);
		const forkFile = command[command.indexOf("--session") + 1];
		const fork = SessionManager.open(forkFile);
		expect(fork.getHeader()?.parentSession).toBe(file);
		expect(fork.getSessionId()).not.toBe(id);
		expect(fork.getBranch().flatMap((entry) => entry.type === "message" && entry.message.role === "user" ? [entry.message.content] : [])).toEqual(["Shared context", "Selected branch"]);
		expect(fork.getLabel(h.manager.getBranch()[1].id)).toBe("shared");
		expect(h.manager.getSessionFile()).toBe(file);
		expect(h.manager.getSessionId()).toBe(id);
		expect(h.manager.getLeafId()).toBe(leaf);
		expect(readFileSync(file, "utf8")).toBe(before);
		expect(h.notices).toEqual([]);
	});

	it("delivers the literal prompt only after registration, never in the launch command", async () => {
		const h = await harness("ready");
		const prompt = "-inspect 'quoted paths'; do not run shell commands";
		await h.session.prompt(`/split fork ${prompt}`);
		const launch = h.calls()[1];
		expect(JSON.stringify(h.calls())).not.toContain(prompt);
		const { env } = JSON.parse(launch.at(-1)!).layout.block.options;
		expect(env.PI_AGENT_TICKET).toBeTruthy();
		expect(env.PI_AGENT_TICKET).not.toBe(env.PI_AGENT_LAUNCH);
		expect(JSON.parse(readFileSync(join(h.root, "delivered.json"), "utf8"))).toMatchObject({
			action: "pi.launch", args: { message: prompt, ticket: env.PI_AGENT_TICKET },
		});
		expect(h.notices).toEqual([]);
		expect(h.files()).toHaveLength(2);
		expect(h.errors).toEqual([]);
	});

	it("appends below the entire sidebar from any pane and refuses a fourth before forking", async () => {
		const h = await harness();
		const a = { block_id: "block:source" };
		const b = { block_id: "block:b" };
		const c = { block_id: "block:c" };
		const pair = { split: { split_id: "split:pair", direction: "vertical", ratio: 0.5, before: b, after: c } };
		function sidebar(after: object) {
			writeFileSync(join(h.root, "layout"), JSON.stringify({
				split: { split_id: "split:root", direction: "horizontal", ratio: 0.6, before: a, after },
			}));
		}
		sidebar(b);
		await h.session.prompt("/split");
		expect(JSON.parse(h.calls().at(-1)!.at(-1)!)).toMatchObject({ anchor_id: "block:b", direction: "vertical", ratio: 0.5 });
		sidebar(pair);
		vi.stubEnv("REX_BLOCK", "block:c");
		await h.session.prompt("/split");
		expect(JSON.parse(h.calls().at(-1)!.at(-1)!)).toMatchObject({ anchor_id: "split:pair", direction: "vertical", ratio: 2 / 3 });
		sidebar({ split: { split_id: "split:three", direction: "vertical", ratio: 2 / 3, before: pair, after: { block_id: "block:d" } } });
		const before = h.files();
		await h.shortcut();
		expect(h.notices.at(-1)?.message).toContain("Sidebar full (3/3)");
		expect(h.calls()).toHaveLength(5);
		expect(h.files()).toEqual(before);
		await h.session.prompt("/tab");
		expect(h.calls().at(-1)?.[1]).toBe("run");
	});

	it("honors the configured width and sidebar limit", async () => {
		const h = await harness();
		writeFileSync(join(h.root, "split.json"), JSON.stringify({ sidebarWidth: 50, maxSidebarPanes: 1 }));
		await h.session.prompt("/split");
		expect(JSON.parse(h.calls()[1].at(-1)!).ratio).toBe(0.5);
		writeFileSync(join(h.root, "layout"), JSON.stringify({ split: {
			split_id: "split:root", direction: "horizontal", ratio: 0.5,
			before: { block_id: "block:source" }, after: { block_id: "block:b" },
		} }));
		await h.session.prompt("/split");
		expect(h.notices.at(-1)?.message).toContain("Sidebar full (1/1)");
	});

	it("opens a fresh tab in the source session without splitting or resuming", async () => {
		const h = await harness();
		await h.session.prompt("/tab");
		const launch = h.calls()[1];
		expect(launch.slice(0, 4)).toEqual(["--autostart=false", "run", "--session", "session:project"]);
		expect(launch.slice(launch.indexOf("--") + 1)).toEqual([
			process.execPath, process.argv[1], "--provider", "split-test", "--model", "local", "--thinking", "off",
		]);
	});

	function pendingLaunch(manager: SessionManager) {
		manager.appendMessage({
			role: "assistant", api: "openai-completions", provider: "split-test", model: "local", timestamp: 4, stopReason: "toolUse",
			content: [{ type: "toolCall", id: "pending", name: "agent_launch", arguments: {} }],
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		});
	}

	it.each(["split", "tab"])("agent_launch opens a %s without copying its pending call", async placement => {
		const h = await harness("ready");
		pendingLaunch(h.manager);
		const runner = h.session.extensionRunner;
		const tool = runner.getToolDefinition("agent_launch")!;
		const args = { kind: "fork", prompt: "Check the branch" };
		expect(Check(tool.parameters, args)).toBe(false);
		const result = await tool.execute("pending", { ...args, placement }, undefined, undefined, runner.createContext());
		expect(result.content).toEqual([{ type: "text", text: "Pi ready." }]);
		const launch = h.calls()[1];
		expect(launch).toContain(placement === "split" ? "session.new_split" : "run");
		const command = placement === "split" ? JSON.parse(launch.at(-1)!).layout.block.options.command : launch;
		const fork = SessionManager.open(command[command.lastIndexOf("--session") + 1]);
		expect(fork.getBranch().findLast(entry => entry.type === "message")).toMatchObject({ message: { content: "Selected branch" } });
	});

	it("keeps one detached fork without claiming readiness when another Pi answers", async () => {
		const h = await harness();
		pendingLaunch(h.manager);
		await h.session.prompt("/background fork /quit");
		const launches = h.calls().filter(args => args[3] === "session.new_block");
		expect(launches).toHaveLength(1);
		const { options } = JSON.parse(launches[0].at(-1)!);
		expect(options.env.PI_AGENT_PARENT).toMatch(/^client:source\//);
		expect(JSON.stringify(options)).not.toContain("/quit");
		expect(h.calls().some(args => args[3] === "client.perform")).toBe(false);
		const fork = SessionManager.open(options.command[options.command.indexOf("--session") + 1]);
		expect(fork.getBranch().findLast(entry => entry.type === "message")).toMatchObject({ message: { content: "Selected branch" } });
		expect(h.files()).toHaveLength(2);
		expect(h.notices.at(-1)?.message).toContain("readiness is unconfirmed");
	});

	it("does not leave an unused fork if the source block is gone", async () => {
		const h = await harness("gone");
		const files = h.files();
		await h.shortcut();
		expect(h.files()).toEqual(files);
		expect(h.notices.at(-1)?.message).toContain("missing block");
		expect(h.calls()).toHaveLength(1);
	});

	it("refuses Rex's fallback window when it does not contain the invoking pane", async () => {
		const h = await harness();
		writeFileSync(join(h.root, "layout"), JSON.stringify({ block_id: "block:other" }));
		await h.shortcut();
		expect(h.calls()).toHaveLength(1);
		expect(h.files()).toHaveLength(1);
		expect(h.notices.at(-1)?.message).toContain("invoking Rex block");
	});

	it("retains the fork on ambiguous launch failures instead of deleting or retrying it", async () => {
		const h = await harness("unknown");
		await h.shortcut();
		expect(h.files()).toHaveLength(2);
		expect(h.calls()).toHaveLength(2);
		expect(h.notices.at(-1)?.message).toContain("Fork preserved at");
	});

	it("pins the invocation leaf while the parent appends during Rex lookup", async () => {
		const h = await harness("hold");
		const opening = h.shortcut();
		await expect.poll(() => readdirSync(h.root).includes("checking")).toBe(true);
		await h.shortcut();
		expect(h.calls()).toHaveLength(1);
		const later = h.manager.appendMessage({ role: "user", content: "Later parent work", timestamp: 4 });
		writeFileSync(join(h.root, "release"), "");
		await opening;
		const args = JSON.parse(h.calls()[1].at(-1)!).layout.block.options.command;
		const fork = SessionManager.open(args[args.lastIndexOf("--session") + 1]);
		expect(fork.getBranch().some((entry) => entry.id === later)).toBe(false);
		expect(h.manager.getLeafId()).toBe(later);
	});

	it("continues only this parent's finished subagents and blocks direct access during a run", async () => {
		const h = await harness();
		const child = SessionManager.create(h.cwd, h.manager.getSessionDir(), { parentSession: h.manager.getSessionFile() });
		child.appendCustomEntry(SUBAGENT_OWNER, child.getSessionId());
		child.appendMessage({ role: "user", content: "Review", timestamp: 1 });
		const sessionFile = child.getSessionFile()!;
		await h.session.prompt(`/split session ${JSON.stringify(sessionFile)}`);
		expect(h.notices.at(-1)?.message).toContain("not released");
		expect(h.calls()).toHaveLength(1);
		child.appendCustomEntry(SUBAGENT_OWNER, null);
		const result = { sessionFile, sessionId: child.getSessionId(), task: "Review", status: "succeeded" };
		h.manager.appendMessage({
			role: "toolResult", toolName: "subagent", toolCallId: "call", timestamp: 2, isError: false, content: [],
			details: { results: [result, { ...result, status: "running" }, { ...result, sessionFile: h.manager.getSessionFile()! }] },
		});
		h.custom.mockResolvedValue({ kind: "subagent", placement: "tab" });
		await h.session.prompt("/open");
		expect(h.options).toEqual([["1. succeeded · Review"]]);
		expect(h.calls().at(-1)?.[1]).toBe("run");
		expect(h.calls().at(-1)?.slice(-4)).toEqual([process.execPath, process.argv[1], "--session", sessionFile]);
	});

	it("excludes the current session from resume and cancels without launching", async () => {
		const h = await harness();
		await h.session.prompt("/open");
		expect(h.calls()).toEqual([]);
		const other = SessionManager.create(h.cwd, h.manager.getSessionDir());
		other.appendMessage({ role: "user", content: "Other", timestamp: 1 });
		h.custom.mockResolvedValue({ kind: "session", placement: "split" });
		await h.session.prompt("/open");
		expect(h.options).toEqual([["1. Other"]]);
		expect(JSON.parse(h.calls().at(-1)!.at(-1)!).layout.block.options.command.slice(-2)).toEqual(["--session", other.getSessionFile()]);
	});

	it("refuses outside Rex and for ephemeral sessions without creating artifacts", async () => {
		const h = await harness("ok", false);
		await h.shortcut();
		expect(h.calls()).toEqual([]);
		expect(h.notices.at(-1)?.message).toContain("No saved conversation");
		vi.stubEnv("REX_BLOCK", "");
		await h.shortcut();
		expect(h.calls()).toEqual([]);
		expect(h.notices.at(-1)?.message).toContain("requires a Rex block");
	});
});
