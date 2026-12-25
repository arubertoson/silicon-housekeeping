import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { expect, it, onTestFinished, vi } from "vitest";
import sessionName from "../extensions/session-name.ts";
import { applyChanges, THREADS_ENTRY, emptyThreads } from "../support/threads.ts";
import { NAME_HINT } from "../support/session-name.ts";

async function open(prepare?: (manager: SessionManager) => void) {
	const cwd = mkdtempSync(join(tmpdir(), "session-name-"));
	vi.stubEnv("PI_CODING_AGENT_DIR", cwd);
	const manager = SessionManager.inMemory(cwd);
	prepare?.(manager);
	const runtime = await ModelRuntime.create({ authPath: join(cwd, "auth.json"), modelsPath: null, refreshOnCreate: false });
	const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	runtime.registerProvider("test", {
		api: "openai-completions", baseUrl: "http://127.0.0.1:1", apiKey: "offline",
		models: ["chat", "cheap"].map((id, i) => ({ id, name: id, reasoning: false, input: ["text"],
			contextWindow: 100000, maxTokens: 2000, cost: { ...cost, input: 10 - i } })),
	});
	const names: string[] = [];
	const chat: Array<string | undefined> = [];
	runtime.streamSimple = (model, context) => {
		const stream = createAssistantMessageEventStream();
		if (model.id === "cheap") names.push(JSON.stringify(context.messages));
		else chat.push(manager.getSessionName());
		stream.push({ type: "done", reason: "stop", message: {
			role: "assistant", api: model.api, provider: model.provider, model: model.id, stopReason: "stop",
			content: [{ type: "text", text: model.id === "cheap" ? `Discussion ${names.length}` : "Chat reply" }],
			timestamp: Date.now(), usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
		} });
		return stream;
	};
	let api: ExtensionAPI;
	const settingsManager = SettingsManager.inMemory({ cacheWarming: "off" });
	const loader = new DefaultResourceLoader({ cwd, agentDir: cwd, settingsManager, noExtensions: true,
		noSkills: true, noPromptTemplates: true, noThemes: true, extensionFactories: [sessionName, pi => { api = pi; }] });
	await loader.reload();
	const { session } = await createAgentSession({ cwd, agentDir: cwd, sessionManager: manager, modelRuntime: runtime,
		settingsManager, resourceLoader: loader, model: runtime.getModel("test", "chat"), thinkingLevel: "off",
		scopedModels: ["chat", "cheap"].map(id => ({ model: runtime.getModel("test", id)! })) });
	onTestFinished(async () => {
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
		vi.unstubAllEnvs();
		rmSync(cwd, { recursive: true, force: true });
	});
	await session.bindExtensions({ mode: "tui" });
	return { manager, session, names, chat, suggest: (name: string) => api.events.emit(NAME_HINT, name) };
}

it("names immediately, then uses the cheaper scoped model once per ten further exchanges", async () => {
	const { manager, session, names, chat } = await open();
	expect(manager.getSessionName()).toBeUndefined();
	await session.prompt("Help with threads");
	expect(chat).toEqual(["Help with threads"]);
	await vi.waitFor(() => expect(manager.getSessionName()).toBe("Discussion 1"));
	for (let i = 0; i < 9; i++) await session.prompt("Continue");
	expect(names).toHaveLength(1);
	await session.prompt("New direction");
	await vi.waitFor(() => expect(manager.getSessionName()).toBe("Discussion 2"));
	const history = JSON.stringify(manager.buildSessionProjection().messages);
	expect(history).not.toContain("Discussion 1");
	expect(history).not.toContain("Name this conversation");
});

it("adopts a heavy session once using bounded excerpts and the thread list", async () => {
	const { names, manager, session } = await open(manager => {
		for (let index = 0; index < 150; index++) {
			manager.appendMessage({ role: "user", content: `Turn ${index} ${"x".repeat(2000)}`, timestamp: index });
		}
		manager.appendCustomEntry(THREADS_ENTRY, applyChanges(emptyThreads(), { add: ["Thread transfer"] }));
	});
	await vi.waitFor(() => expect(manager.getSessionName()).toBe("Discussion 1"));
	await session.reload();
	expect(names).toHaveLength(1);
	expect(names[0]).toContain("Thread transfer");
	expect(names[0]).toContain("Turn 149");
	expect(names[0].length).toBeLessThan(6000);
});

it("lets a workflow take over an automatic title but respects a manual rename even to identical text", async () => {
	const { session, manager, suggest } = await open();
	await session.prompt("Plan the change");
	suggest("TODO-123 Review");
	expect(manager.getSessionName()).toBe("TODO-123 Review");
	session.setSessionName("TODO-123 Review");
	await session.reload();
	suggest("TODO-456 Another");
	expect(manager.getSessionName()).toBe("TODO-123 Review");
});

it("gives a split fork its own provisional name without protecting the copied parent title", async () => {
	vi.stubEnv("PI_SESSION_FORK", "1");
	const { session, manager } = await open(manager => manager.appendSessionInfo("Parent topic"));
	expect(manager.getSessionName()).toBe("Fork · Parent topic");
	expect(process.env.PI_SESSION_FORK).toBeUndefined();
	await session.prompt("Explore a new direction");
	await vi.waitFor(() => expect(manager.getSessionName()).toBe("Discussion 1"));
});
