import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
	type ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import splitExtension from "../extensions/split.ts";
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
if (args[1] === "block" && args[2] === "inspect") {
	if (scenario === "gone") { console.error("missing block"); process.exit(1); }
	console.log(JSON.stringify({ session_id: "session:project", block: { block_id: args[3] } }));
	if (scenario === "hold") {
		fs.writeFileSync(path.join(root, "checking"), "");
		const timer = setInterval(() => {
			if (fs.existsSync(path.join(root, "release"))) { clearInterval(timer); process.exit(0); }
		}, 5);
		setTimeout(() => process.exit(1), 3000).unref();
	}
} else if (args[1] === "split" || args[1] === "run") {
	if (scenario === "unknown") { console.error("placement failed after launch"); process.exit(1); }
	console.log(JSON.stringify({ block_ids: ["block:child"], anchor_id: process.env.REX_BLOCK, window_id: "window:tab" }));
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
		extensionFactories: [splitExtension],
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
		expect(h.calls()[0]).toEqual(["--autostart=false", "block", "inspect", "block:source", "--json"]);
		const launch = h.calls()[1];
		expect(launch.slice(0, launch.indexOf("--") + 2)).toEqual([
			"--autostart=false", "split", "--block", "block:source", "--split", expect.stringMatching(/^(right|below)$/), "--session", "session:project",
			"--cwd", h.cwd, "--shell=none", "--env", expect.stringMatching(/^PATH=/), "--json", "--", process.execPath,
		]);
		const paths = launch[launch.indexOf("--env") + 1].slice("PATH=".length).split(":");
		expect(paths[0]).toBe(join(h.root, "bin"));
		expect(paths).toHaveLength(new Set(paths).size);
		const forkFile = launch[launch.lastIndexOf("--session") + 1];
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

	it("the slash command passes an optional prompt as one literal argument", async () => {
		const h = await harness();
		const prompt = "-inspect 'quoted paths'; do not run shell commands";
		await h.session.prompt(`/split fork ${prompt}`);
		const launch = h.calls()[1];
		expect(launch.slice(-2)).toEqual(["--", prompt]);
		expect(h.files()).toHaveLength(2);
		expect(h.errors).toEqual([]);
	});

	it("adapts to pane size and honors preferences unless the user overrides them", async () => {
		const h = await harness();
		const direction = () => {
			const args = h.calls().at(-1)!;
			return args[args.indexOf("--split") + 1];
		};
		const size = (columns: number, rows: number) => {
			Object.defineProperties(process.stdout, { columns: { value: columns, configurable: true }, rows: { value: rows, configurable: true } });
		};
		const original = Object.getOwnPropertyDescriptors(process.stdout);
		cleanup.push(() => {
			for (const key of ["columns", "rows"] as const) {
				if (original[key]) Object.defineProperty(process.stdout, key, original[key]);
				else Reflect.deleteProperty(process.stdout, key);
			}
		});
		size(200, 50);
		await h.session.prompt("/split");
		expect(direction()).toBe("right");
		size(100, 30);
		await h.session.prompt("/split");
		expect(direction()).toBe("below");
		writeFileSync(join(h.root, "split.json"), JSON.stringify({ minColumns: 45, splitRight: false, splitBelow: false }));
		await h.session.prompt("/split");
		expect(direction()).toBe("left");
		size(180, 100);
		await h.session.prompt("/split");
		expect(direction()).toBe("above");
		await h.session.prompt("/split fork below Review");
		expect(direction()).toBe("below");
		expect(h.calls().at(-1)?.slice(-2)).toEqual(["--", "Review"]);
	});

	it("opens a fresh tab in the source session without splitting or resuming", async () => {
		const h = await harness();
		await h.session.prompt("/tab");
		const launch = h.calls()[1];
		expect(launch.slice(0, 4)).toEqual(["--autostart=false", "run", "--session", "session:project"]);
		expect(launch.slice(launch.indexOf("--") + 1)).toEqual([process.execPath, process.argv[1]]);
	});

	it("does not leave an unused fork if the source block is gone", async () => {
		const h = await harness("gone");
		const files = h.files();
		await h.shortcut();
		expect(h.files()).toEqual(files);
		expect(h.notices.at(-1)?.message).toContain("missing block");
		expect(h.calls()).toHaveLength(1);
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
		const args = h.calls()[1];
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
		expect(h.calls().at(-1)?.slice(-2)).toEqual(["--session", sessionFile]);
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
		expect(h.calls().at(-1)?.slice(-2)).toEqual(["--session", other.getSessionFile()]);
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
