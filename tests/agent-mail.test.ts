import { fileURLToPath } from "node:url";
import { createAgentSession, DefaultResourceLoader, type ExtensionAPI, type ExtensionUIContext, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { expect, onTestFinished, vi } from "vitest";
import { listPeers, receiveMail, requestBrief, sendMail, takeParent } from "../support/agent-mail.ts";
import { communication, RECEIVED, type Reply } from "../support/communication.ts";
import { privateRex, rexTest } from "./private-rex.ts";

rexTest("Rex acknowledges only enqueue at the exact live Pi registration", async () => {
	const server = await privateRex();
	const inboxes: ReturnType<typeof receiveMail>[] = [];
	try {
		const reports: string[] = [];
		const disconnected = vi.fn();
		const identity = { project: "other", conversation: "Review" };
		const first = receiveMail(() => ({ project: "local", conversation: "Review" }), () => false, disconnected);
		const marker = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
		vi.stubEnv("REX_BLOCK", "block:child");
		const second = receiveMail(() => identity, text => {
			reports.push(text);
			return true;
		}, disconnected, marker);
		const duplicate = receiveMail(() => ({ project: "other", conversation: "Review" }), () => false, disconnected);
		inboxes.push(first, second, duplicate);
		await vi.waitFor(() => expect(first.address && second.address && duplicate.address).toBeTruthy());
		vi.stubEnv("PI_AGENT_PARENT", second.address);
		const parent = takeParent()!;
		expect(takeParent()).toBeUndefined();
		vi.stubEnv("PI_AGENT_PARENT", first.address);
		const other = takeParent()!;
		expect(await listPeers(other, undefined, { marker, block: "block:child" })).toEqual([{ ...identity, to: parent }]);
		const peers = await listPeers(other);
		expect(peers).toHaveLength(2);
		expect(peers).toContainEqual({ ...identity, to: duplicate.address });
		expect(peers).toContainEqual({ ...identity, to: parent });
		identity.conversation = "Renamed";
		duplicate.close();
		expect(await listPeers(other)).toEqual([{ ...identity, to: parent }]);
		expect(await sendMail(`${parent.split("/")[0]}/${other.split("/")[1]}`, "wrong session")).toContain("refused");
		expect(await sendMail(other, "full")).toContain("refused");
		const message = "Findings 🐈\n/quit";
		expect(await sendMail(parent, message)).toContain("Received");
		second.close();
		expect(second.address).toBeUndefined();
		expect(await sendMail(parent, "stale")).toContain("no longer available");
		expect(reports).toEqual([message]);
		server.kill();
		await vi.waitFor(() => expect(disconnected).toHaveBeenCalledOnce());
		expect(first.address).toBeUndefined();
	} finally {
		for (const inbox of inboxes) inbox.close();
	}
});

rexTest("both Pis can reload while reports arrive at the original inbox", async () => {
	await privateRex();
	const cwd = process.env.HOME!;
	vi.stubEnv("PI_CODING_AGENT_DIR", cwd);
	vi.stubEnv("REX_BLOCK", "block:test");
	const modelRuntime = await ModelRuntime.create({ authPath: `${cwd}/auth.json`, modelsPath: null, refreshOnCreate: false });
	async function open(parent?: string) {
		vi.stubEnv("PI_AGENT_PARENT", parent);
		const manager = SessionManager.inMemory(cwd);
		const settingsManager = SettingsManager.inMemory();
		let api: ExtensionAPI;
		const loader = new DefaultResourceLoader({ cwd, agentDir: cwd, settingsManager,
			noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true,
			additionalExtensionPaths: [fileURLToPath(new URL("../extensions/inbox.ts", import.meta.url))],
			extensionFactories: [pi => { api = pi; }],
		});
		await loader.reload();
		const { session } = await createAgentSession({ cwd, agentDir: cwd, sessionManager: manager, modelRuntime,
			settingsManager, resourceLoader: loader });
		onTestFinished(async () => {
			await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			session.dispose();
		});
		const select = vi.fn();
		const ui: Partial<ExtensionUIContext> = { select, notify: vi.fn(), setStatus: vi.fn() };
		await session.bindExtensions({ mode: "tui", uiContext: ui as ExtensionUIContext });
		const link = () => communication(api, manager.getSessionId());
		const address = () => link()?.address;
		await vi.waitFor(() => expect(address()).toBeTruthy());
		return { session, address, select, send: (text: string) => link()?.sendToLauncher(text) };
	}
	const parent = await open();
	const original = parent.address()!;
	const child = await open(original);
	expect(await child.send("before")).toBe(RECEIVED);
	for (const text of ["during", "again"]) {
		await child.session.reload();
		await parent.session.reload({ beforeSessionStart: async () => {
			expect(await child.send(text)).toBe(RECEIVED);
		} });
		expect(parent.address()).toBe(original);
	}
	// An inbox parked by the pre-merge extension only had bridge.close().
	const manager = parent.session.extensionRunner.createContext().sessionManager;
	await parent.session.reload({ beforeSessionStart: async () => {
		const parked = Reflect.get(globalThis, Symbol.for("silicon-housekeeping:inbox-reload")).get(manager);
		delete parked.inbox.protocol;
		delete parked.inbox.close;
	} });
	await vi.waitFor(() => expect(parent.address()).toBeTruthy());
	expect(parent.address()).not.toBe(original);
	expect(await child.send("old address")).not.toBe(RECEIVED);
	await parent.session.prompt("/inbox");
	expect(parent.select.mock.calls[0]?.[1]).toEqual(["1. before", "2. during", "3. again"]);
	const upgraded = parent.address()!;
	await parent.session.extensionRunner.emit({ type: "session_shutdown", reason: "new" });
	expect(await sendMail(upgraded, "stale")).not.toBe(RECEIVED);
});

rexTest("a pending export leaves the inbox responsive and replies only to its own request", async () => {
	await privateRex();
	const prepare = vi.fn<(reply: Reply) => void>();
	const source = receiveMail(() => ({ project: "test", conversation: "Source" }), () => true, vi.fn(), undefined, prepare);
	onTestFinished(() => source.close());
	await vi.waitFor(() => expect(source.address).toBeTruthy());
	const to = source.address!;
	const signal = AbortSignal.timeout(4500);
	await expect(requestBrief(`${to.split("/")[0]}/00000000-0000-0000-0000-000000000000`, signal)).rejects.toThrow("unavailable");
	expect(prepare).not.toHaveBeenCalled();
	const result = requestBrief(to, signal);
	await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce());
	expect(await sendMail(to, "Independent report")).toBe(RECEIVED);
	await expect(requestBrief(to, signal)).rejects.toThrow("busy");
	const brief = "A 🐈\n".repeat(75000);
	prepare.mock.calls[0][0](brief);
	expect((await result) === brief).toBe(true);
});

rexTest("disconnecting during generation ends the request without a partial response", async () => {
	await privateRex();
	const prepare = vi.fn();
	const source = receiveMail(() => ({ project: "test", conversation: "Source" }), () => true, vi.fn(), undefined, prepare);
	onTestFinished(() => source.close());
	await vi.waitFor(() => expect(source.address).toBeTruthy());
	const result = requestBrief(source.address!, AbortSignal.timeout(4200));
	await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce());
	// Let the source acknowledge the request before disconnecting mid-export.
	expect(await sendMail(source.address!, "Still here")).toBe(RECEIVED);
	source.close();
	await expect(result).rejects.toThrow("Source disconnected");
});
