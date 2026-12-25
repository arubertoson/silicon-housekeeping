import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import {
	createAgentSession, DefaultResourceLoader, type ExtensionUIContext, ModelRuntime, SessionManager, SettingsManager, type Theme,
} from "@earendil-works/pi-coding-agent";
import { expect, it, onTestFinished, vi } from "vitest";
import type { Component, TUI } from "@earendil-works/pi-tui";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { visibleWidth } from "@earendil-works/pi-tui";
import { mergeView, type MergeReport } from "../support/thread-merge-view.ts";
import { testTheme } from "./theme-fixture.ts";
import { applyChanges, CANVAS_ENTRY, emptyCanvas } from "../support/canvas.ts";
import { canvasPane } from "../support/canvas-pane.ts";
import { watchFocus } from "../support/canvas-focus.ts";
import { planLaunch } from "../support/rex-sidebar.ts";
import { SPLIT_CHANNEL, type SplitRequest } from "../support/split.ts";
import { privateRex, rexTest } from "./private-rex.ts";
import { reconcile } from "../support/thread-merge.ts";
import { listPeers } from "../support/agent-mail.ts";

it("keeps ambiguous thoughts separate and rejects incomplete or destructive imports", () => {
	const local = applyChanges(emptyCanvas(), { add: ["Cache", "Old"], remove: [2], focus: 1 });
	const brief = { threads: [
		{ id: 1, title: "Cache", summary: "Storage limits", context: "Disk, not prompts" },
		{ id: 3, title: "Prompt reuse", summary: "Use a baseline", context: "Snapshots break reuse" },
	] };
	const first = { row: 1, separate: "Disk limits, not #1 prompt reuse" };
	const second = { row: 2, into: 1, summary: "Baseline", conflict: "Static vs sliding" };
	expect(() => reconcile(local, brief, { decisions: [first, { ...second, into: 3 }] })).toThrow();
	expect(() => reconcile(local, brief, { decisions: [first, first] })).toThrow();
	const { canvas, report } = reconcile(local, brief, { decisions: [first, second] });
	expect(canvas).toMatchObject({ focus: 1, threads: [{ id: 1, summary: "Baseline" }, { id: 3, summary: "Storage limits" }] });
	expect(report).toContain(first.separate);
	expect(report).toContain(second.conflict);
});

it("keeps conflicts visible and expands all merge reasons and summaries within the terminal width", () => {
	const report: MergeReport = {
		name: "Testing",
		changes: [1, 2, 3].map(id => ({ id, title: `Title ${id}`, consolidated: false,
			separate: `Different scope ${id}`, conflict: id === 3 ? "Two competing decisions" : undefined })),
		threads: [{ id: 3, title: "Title 3", summary: "A longer summary with a wide character 界 at the end" }],
	};
	const theme = testTheme();
	const compact = stripVTControlCharacters(mergeView(report, false, theme).render(60).join("\n"));
	expect(compact).toContain("Two competing decisions");
	expect(compact).not.toContain("Different scope 3");
	expect(compact).not.toContain("A longer summary");
	const expanded = mergeView(report, true, theme).render(30);
	expect(expanded.every(line => visibleWidth(line) <= 30)).toBe(true);
	const full = stripVTControlCharacters(expanded.join("\n"));
	expect(full).toContain("Different scope 3");
	expect(full.replace(/\s+/g, " ")).toContain(report.threads[0].summary);
});

it("rejects a partial edit and preserves identity across merging and pruning", () => {
	const initial = applyChanges(emptyCanvas(), { add: ["Navigation", "Maps", "Visibility"], focus: 2 });
	expect(() => applyChanges(initial, { remove: [1, 99] })).toThrow("Unknown thread");
	const merged = applyChanges(initial, { merge: [{ from: 2, into: 1 }], remove: [3] });
	expect(applyChanges(merged, { add: ["Recall"] })).toMatchObject({
		focus: 1, threads: [{ id: 1, title: "Navigation" }, { id: 4, title: "Recall" }],
	});
});

it("keeps the fork's cached context stable and hands off only the selected discussion", async () => {
	const root = mkdtempSync(join(tmpdir(), "canvas-test-"));
	onTestFinished(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });
	vi.stubEnv("PI_CODING_AGENT_DIR", root);
	vi.stubEnv("REX_BLOCK", "block:offline");
	vi.stubEnv("TMPDIR", root);
	vi.stubEnv("PATH", root);
	const runtime = await ModelRuntime.create({ authPath: join(root, "auth.json"), modelsPath: null, refreshOnCreate: false });
	runtime.registerProvider("test", {
		api: "openai-completions", baseUrl: "http://127.0.0.1:1", apiKey: "offline",
		models: [{ id: "local", name: "Local", reasoning: false, input: ["text"], contextWindow: 100000,
			maxTokens: 1000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
	});
	const prompts: string[] = [];
	const launches: SplitRequest[] = [];
	runtime.streamSimple = (model, context) => {
		prompts.push(JSON.stringify(context.messages));
		const stream = createAssistantMessageEventStream();
		const handoff = prompts.length === 4 || prompts.length === 5;
		const reason = prompts.length <= 2 || handoff ? "toolUse" : "stop";
		stream.push({ type: "done", reason, message: {
			role: "assistant", api: model.api, provider: model.provider, model: model.id, stopReason: reason,
			content: reason === "stop" ? [{ type: "text" as const, text: "Unexpected continuation" }] : [{
				type: "toolCall", id: `update${prompts.length}`, name: handoff ? "handoff_thread" : "update_canvas",
				arguments: handoff ? { brief: "Keep the compact strip." } : prompts.length === 1
					? { add: [{ title: "Discovery", summary: "Keep the\ncompact strip." }], focus: 1,
						reflection: "A connection", recommendation: "Try this" }
					: { update: [{ id: 1, title: "Fork" }] },
			}], timestamp: Date.now(), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		} });
		return stream;
	};
	let widget: Component | undefined;
	const setWidget = (_key: string, factory: Parameters<ExtensionUIContext["setWidget"]>[1]) => {
		const theme = { fg: (_color: string, text: string) => text } as Theme;
		widget = factory?.({} as TUI, theme);
	};
	async function open(manager: SessionManager) {
		const settingsManager = SettingsManager.inMemory({ retry: { enabled: false }, cacheWarming: "off" });
		const loader = new DefaultResourceLoader({ cwd: root, agentDir: root, settingsManager, noExtensions: true,
			noSkills: true, noPromptTemplates: true, noThemes: true,
			additionalExtensionPaths: [fileURLToPath(new URL("../extensions/canvas.ts", import.meta.url))],
			extensionFactories: [pi => {
				pi.events.on(SPLIT_CHANNEL, receive => {
					if (typeof receive === "function") receive(async (request: SplitRequest) => {
						launches.push(request);
						return { status: "launched", pane: "block:child" };
					});
				});
			}],
		});
		await loader.reload();
		expect(loader.getExtensions().errors).toEqual([]);
		const { session } = await createAgentSession({ cwd: root, agentDir: root, modelRuntime: runtime, settingsManager,
			resourceLoader: loader, sessionManager: manager, model: runtime.getModel("test", "local"), thinkingLevel: "off" });
		onTestFinished(async () => {
			await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			session.dispose();
		});
		const uiContext = { notify: vi.fn(), setWidget } as Partial<ExtensionUIContext>;
		await session.bindExtensions({ mode: "tui", uiContext: uiContext as ExtensionUIContext });
		return session;
	}
	const manager = SessionManager.create(root, join(root, "sessions"));
	manager.appendMessage({ role: "user", content: "Explore discovery", timestamp: 1 });
	const session = await open(manager);
	expect(session.getActiveToolNames()).not.toContain("update_canvas");
	await session.prompt("/threads");
	await vi.waitFor(() => expect(session.isStreaming).toBe(false));
	expect(prompts).toHaveLength(1);
	expect(prompts[0]).toContain("Explore discovery");
	const latest = (source: SessionManager) => source.getBranch().findLast(item => item.type === "custom" && item.customType === CANVAS_ENTRY);
	expect(latest(manager)).toMatchObject({ data: { focus: 1 } });
	const file = manager.createBranchedSession(manager.getLeafId()!);
	const branch = SessionManager.open(file!);
	const kept = branch.appendMessage({ role: "user", content: "Keep the focus", timestamp: 2 });
	branch.appendCompaction("Previous discussion", kept, 5000);
	vi.stubEnv("REX_BLOCK", undefined);
	const fork = await open(SessionManager.open(file!));
	expect(fork.getActiveToolNames()).toContain("update_canvas");
	const runner = fork.extensionRunner;
	await runner.getShortcuts({}).get("alt+c")!.handler(runner.createContext());
	expect(widget?.render(60)).toEqual([expect.stringContaining("Threads"), "▶ 1  Discovery", "     Keep the compact strip."]);
	expect(widget?.handleInput).toBeUndefined();
	await fork.prompt("Refine 1");
	expect(widget?.render(60).join("\n")).toContain("▶ 1  Fork");
	await fork.prompt("/threads");
	expect(widget).toBeUndefined();
	vi.stubEnv("REX_BLOCK", "block:offline");
	expect(prompts).toHaveLength(2);
	expect(prompts[1].match(/current canvas is reference/g)).toHaveLength(1);
	expect(prompts[1]).toContain('\\"nextId\\":2');
	expect(latest(SessionManager.open(file!))).toMatchObject({ data: { threads: [{ title: "Fork", summary: "Keep the\ncompact strip." }] } });
	await fork.prompt("What changed?");
	expect(prompts).toHaveLength(3);
	// The prior request must remain an exact prefix, even after a canvas edit.
	expect(prompts[2].startsWith(prompts[1].slice(0, -1) + ",")).toBe(true);
	expect(prompts[2]).toContain("Fork");
	expect(prompts[2].match(/current canvas is reference/g)).toHaveLength(1);
	const complete = fork.extensionRunner.getCommand("threads")!.getArgumentCompletions!;
	expect(await complete("h")).toMatchObject([{ value: "handoff " }]);
	expect(await complete("handoff for")).toEqual([{ value: "handoff 1", label: "1  Fork" }]);
	expect(await complete("handoff 99")).toEqual([]);
	await fork.prompt("/threads handoff 99");
	expect(prompts).toHaveLength(3);
	const source = latest(SessionManager.open(file!));
	await fork.prompt("/threads handoff 1");
	await vi.waitFor(() => expect(fork.isStreaming).toBe(false));
	expect(prompts).toHaveLength(4);
	expect(launches).toEqual([{ kind: "fresh", placement: "split", title: "Fork", prompt: expect.stringContaining("Keep the compact strip.") }]);
	expect(launches[0].prompt).toContain("Fork");
	expect(launches[0].prompt).toContain("Do not edit files");
	expect(launches[0].prompt).not.toContain("Previous discussion");
	expect(latest(SessionManager.open(file!))).toEqual(source);
	expect(fork.getActiveToolNames()).not.toContain("handoff_thread");
	// A fresh child need not have started a canvas. Without a parent link the report stays visible.
	const child = SessionManager.inMemory(root);
	child.appendMessage({ role: "user", content: launches[0].prompt!, timestamp: 5 });
	const leaf = await open(child);
	await leaf.prompt("/threads return");
	await vi.waitFor(() => expect(leaf.isStreaming).toBe(false));
	expect(prompts).toHaveLength(5);
	expect(child.getBranch()).toContainEqual(expect.objectContaining({
		type: "custom_message", display: true, content: "Keep the compact strip.",
	}));
	expect(launches).toHaveLength(1);
	expect(leaf.getActiveToolNames()).not.toContain("handoff_thread");
	expect(latest(manager)).toMatchObject({ data: { threads: [{ title: "Discovery" }] } });
});

rexTest("one sidebar follows focus without taking over the /split layout", async () => {
	await privateRex();
	// The terminal process gets its environment from the server, not the test runner.
	const home = process.env.HOME!;
	const runtime = join(process.env.XDG_RUNTIME_DIR!, "rex");
	mkdirSync(runtime, { recursive: true, mode: 0o700 });
	symlinkSync(join(home, "server.sock"), join(runtime, "server.sock"));
	vi.stubEnv("TMPDIR", home);
	const rex = (...args: string[]) => execFileSync("rex", args, { encoding: "utf8" }).trim();
	const session = rex("new", "canvas", "--shell", "none", "--", "/bin/sh");
	const view = () => JSON.parse(rex("window", "inspect", "-s", session, "--json"));
	const source = view().focused_block_id;
	const second = rex("split", "-s", session, "--focus=false", "--shell", "none", "--", "/bin/sh");
	const focus = (id: string) => rex("block", "focus", "-s", session, id);
	vi.stubEnv("REX_BLOCK", source);
	const fail = (error: Error) => { throw error; };
	const pane = canvasPane(emptyCanvas(), source, fail);
	const other = canvasPane(applyChanges(emptyCanvas(), { add: ["Reflection"] }), second, fail);
	let active: string | undefined;
	const stop = watchFocus(block => { active = block; }, () => { active = undefined; });
	try {
		await Promise.all([pane.open(process.cwd()), other.open(process.cwd())]);
		expect(view().layers[0].blocks).toHaveLength(3);
		expect(view().focused_block_id).toBe(source);
		await vi.waitFor(() => expect(active).toBe(source));
		const target = () => view().layers[0].layout.split.after.block_id;
		const capture = () => rex("capture", "-b", target(), "--trim");
		await vi.waitFor(() => expect(capture()).toContain("No threads yet"), { timeout: 5000 });
		pane.update(applyChanges(emptyCanvas(), { add: ["Exploration"], focus: 1 }));
		await vi.waitFor(() => expect(capture()).toContain("▶ 1  Exploration"));
		const sidebar = target();
		focus(second);
		vi.stubEnv("REX_BLOCK", second);
		await vi.waitFor(() => expect(active).toBe(second));
		await other.open(process.cwd());
		expect(target()).toBe(sidebar);
		expect(planLaunch(view(), second, false).split).toMatchObject({ anchor_id: second, direction: "vertical" });
		await vi.waitFor(() => expect(capture()).toContain("Reflection"));
		focus(sidebar);
		pane.close();
		other.update(applyChanges(emptyCanvas(), { add: ["Still here"] }));
		await vi.waitFor(() => expect(capture()).toContain("Still here"));
		focus(source);
		await vi.waitFor(() => expect(capture()).toBe(""));
		focus(second);
		await vi.waitFor(() => expect(capture()).toContain("Still here"));
		rex("block", "close", sidebar);
		await other.open(process.cwd());
		await vi.waitFor(() => expect(capture()).toContain("Still here"), { timeout: 3000 });
	} finally {
		stop();
		pane.close();
		other.close();
	}
}, 12000);

rexTest("one destination command brings a large brief across live sessions without editing the source", async () => {
	await privateRex();
	const root = process.env.HOME!;
	vi.stubEnv("PI_CODING_AGENT_DIR", root);
	vi.stubEnv("REX_BLOCK", "block:test");
	const runtime = await ModelRuntime.create({ authPath: join(root, "auth.json"), modelsPath: null, refreshOnCreate: false });
	const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	runtime.registerProvider("test", {
		api: "openai-completions", baseUrl: "http://127.0.0.1:1", apiKey: "offline",
		models: [{ id: "local", name: "Local", reasoning: false, input: ["text"], contextWindow: 100000, maxTokens: 10000, cost }],
	});
	const prompts: string[] = [];
	const context = "x".repeat(17000) + "Keep the baseline because of prompt reuse.";
	runtime.streamSimple = (model, request) => {
		prompts.push(JSON.stringify(request.messages));
		const stream = createAssistantMessageEventStream();
		const exporting = prompts.length === 1;
		stream.push({ type: "done", reason: "toolUse", message: {
			role: "assistant", api: model.api, provider: model.provider, model: model.id, stopReason: "toolUse",
			content: [{ type: "toolCall", id: `step${prompts.length}`, name: exporting ? "export_threads" : "merge_threads",
				arguments: exporting ? { threads: [{ id: 1, title: "Cache", summary: "Reuse", context }] } : { decisions: [{ row: 1 }] } }],
			timestamp: Date.now(), usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
		} });
		return stream;
	};
	const notify = vi.fn();
	async function open(name: string) {
		const manager = SessionManager.inMemory(root);
		manager.appendSessionInfo(name);
		manager.appendCustomEntry(CANVAS_ENTRY, applyChanges(emptyCanvas(), { add: [name] }));
		const settingsManager = SettingsManager.inMemory({ retry: { enabled: false }, cacheWarming: "off" });
		const loader = new DefaultResourceLoader({ cwd: root, agentDir: root, settingsManager, noExtensions: true,
			noSkills: true, noPromptTemplates: true, noThemes: true,
			additionalExtensionPaths: ["canvas", "inbox"].map(file => fileURLToPath(new URL(`../extensions/${file}.ts`, import.meta.url))),
		});
		await loader.reload();
		const { session } = await createAgentSession({ cwd: root, agentDir: root, modelRuntime: runtime, settingsManager,
			resourceLoader: loader, sessionManager: manager, model: runtime.getModel("test", "local"), thinkingLevel: "off" });
		onTestFinished(async () => {
			await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			session.dispose();
		});
		const ui: Partial<ExtensionUIContext> = { notify, setStatus: vi.fn(), setWidget: vi.fn() };
		await session.bindExtensions({ mode: "tui", uiContext: ui as ExtensionUIContext });
		return { session, edits: () => manager.getBranch().filter(item => item.type === "custom" && item.customType === CANVAS_ENTRY) };
	}
	const source = await open("Cache");
	const main = await open("Main");
	await vi.waitFor(async () => expect(await listPeers("none")).toHaveLength(2));
	await main.session.prompt("/threads merge Cache");
	await vi.waitFor(() => expect(main.edits(), JSON.stringify(notify.mock.calls)).toHaveLength(2));
	expect(main.edits()[1]).toMatchObject({ data: { threads: [{ id: 1, title: "Main" }, { id: 2, title: "Cache" }] } });
	expect(source.edits()).toHaveLength(1);
	expect(prompts).toHaveLength(2);
	expect(prompts[1]).toContain(context);
});
