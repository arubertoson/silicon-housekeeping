import { copyToClipboard, SessionManager, type ExtensionAPI, type ExtensionCommandContext, type ExtensionUIContext, type RegisteredCommand, type SessionMessageEntry, type Theme } from "@earendil-works/pi-coding-agent";
import { getKeybindings, type Component, type Focusable } from "@earendil-works/pi-tui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import copyExtension from "../extensions/copy.ts";

// The OS clipboard is the only external side effect; exercise real session storage and picker input.
vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => ({
	...await importOriginal<typeof import("@earendil-works/pi-coding-agent")>(),
	copyToClipboard: vi.fn(async () => {}),
}));

beforeEach(() => { vi.mocked(copyToClipboard).mockReset().mockResolvedValue(undefined); });

const enter = "\r";
const escape = "\x1b";
const clear = "\x15";
const timestamp = 1_700_000_000_000;
const usage = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function user(session: SessionManager, content: string): string {
	return session.appendMessage({ role: "user", content, timestamp });
}

function assistant(session: SessionManager, content: Extract<SessionMessageEntry["message"], { role: "assistant" }>["content"]): string {
	return session.appendMessage({ role: "assistant", content, timestamp, api: "anthropic-messages", provider: "anthropic", model: "test-model", usage, stopReason: "toolUse" });
}

type Picker = Component & Focusable;
type Script = string[] | ((picker: Picker) => void);

function command(session: SessionManager, scripts: Script[] = [], mode: ExtensionCommandContext["mode"] = "tui") {
	let handler: RegisteredCommand["handler"];
	copyExtension({
		registerCommand(name: string, definition: Omit<RegisteredCommand, "name" | "sourceInfo">) {
			if (name === "copy") handler = definition.handler;
		},
		on() {},
	} as unknown as ExtensionAPI);
	const notify = vi.fn();
	let dialog = 0;
	const custom = vi.fn(async (factory: Parameters<ExtensionUIContext["custom"]>[0]) => {
		let finished = false;
		let result: unknown;
		const picker = await factory(
			{ requestRender: () => {} } as Parameters<typeof factory>[0],
			{ fg: (_color: string, text: string) => text, bg: (_color: string, text: string) => text } as Theme,
			getKeybindings() as Parameters<typeof factory>[2],
			(value) => { finished = true; result = value; },
		) as Picker;
		picker.focused = true;
		picker.render(100);
		const script = scripts[dialog++];
		if (typeof script === "function") script(picker);
		else for (const key of script ?? []) picker.handleInput!(key);
		expect(finished, "picker script must select or cancel").toBe(true);
		return result;
	});
	const ctx = { mode, sessionManager: session, ui: { notify, custom } } as unknown as ExtensionCommandContext;
	return { invoke: (args = "range") => handler(args, ctx), notify, custom };
}

function copied(): string {
	expect(copyToClipboard).toHaveBeenCalledOnce();
	return vi.mocked(copyToClipboard).mock.calls[0][0];
}

describe("/copy range", () => {
	it("copies only the inclusive active-branch range, preserving raw history and tool behavior", async () => {
		const session = SessionManager.inMemory();
		user(session, "Outside before");
		const start = user(session, "Investigate this failure");
		const call = assistant(session, [
			{ type: "thinking", thinking: "Check the file first", thinkingSignature: "opaque-secret" },
			{ type: "text", text: "Reading now", textSignature: "opaque-text" },
			{ type: "toolCall", name: "read", namespace: "functions", id: "call-42", arguments: { path: "/tmp/example", offset: 1 } },
		]);
		const output = `Failure details\n${"line of output\n".repeat(1000)}deep-search-marker\n\`\`\`\`\`\n## fake heading`;
		const result = session.appendMessage({
			role: "toolResult", toolName: "read", toolCallId: "call-42", isError: true,
			content: [{ type: "text", text: output }], details: { fullOutputPath: "/tmp/full-output" }, timestamp,
		});
		session.appendContextEdit(call, { content: "Rewritten context, not original behavior" });
		session.appendCompaction("Summary only", result, 9000);
		const leaf = user(session, "Outside after");
		session.branch(start);
		user(session, "Unrelated abandoned branch");
		session.branch(leaf);
		const before = JSON.stringify(session.getEntries());
		const c = command(session, [["investigate this", enter], ["toolresult deep-search-marker", enter]]);
		await c.invoke();

		const transcript = copied();
		expect(transcript).toContain("messages #2–#4 (inclusive)");
		expect(transcript.match(/^## #\d+ .+$/gm)).toEqual([
			expect.stringContaining(`user [${start}]`),
			expect.stringContaining(`assistant [${call}]`),
			expect.stringContaining(`toolResult [${result}]`),
		]);
		expect(transcript).toContain("Check the file first");
		expect(transcript).toContain("Reading now");
		expect(transcript).toContain("Tool call: functions.read [call-42]");
		expect(transcript).toContain('"path": "/tmp/example"');
		expect(transcript).toContain('"offset": 1');
		expect(transcript).toContain('"toolCallId": "call-42"');
		expect(transcript).toContain('"isError": true');
		expect(transcript).toContain('"fullOutputPath": "/tmp/full-output"');
		expect(transcript).toContain(`\`\`\`\`\`\`text\n${output}\n\`\`\`\`\`\``);
		for (const excluded of ["Outside before", "Outside after", "Unrelated abandoned", "Rewritten context", "Summary only", "opaque-secret", "opaque-text"]) {
			expect(transcript).not.toContain(excluded);
		}
		expect(JSON.stringify(session.getEntries())).toBe(before);
		expect(session.getLeafId()).toBe(leaf);
		expect(c.notify).toHaveBeenCalledWith("Copied 3 messages (#2–#4) to clipboard", "info");
	});

	it("defaults to a single message rather than the whole session", async () => {
		const session = SessionManager.inMemory();
		user(session, "First message");
		user(session, "Second message");
		const c = command(session, [[enter], [enter]]);
		await c.invoke();
		expect(copied()).toContain("First message");
		expect(copied()).not.toContain("Second message");
		expect(c.notify).toHaveBeenCalledWith("Copied 1 message (#1–#1) to clipboard", "info");
	});

	it("supports arrow selection and preserves interleaved calls and multiple results in recorded order", async () => {
		const session = SessionManager.inMemory();
		user(session, "Not selected");
		assistant(session, [
			{ type: "text", text: "Before calls" },
			{ type: "toolCall", id: "call-a", name: "read", arguments: { path: "a" } },
			{ type: "text", text: "Between calls" },
			{ type: "toolCall", id: "call-b", name: "read", arguments: { path: "b" } },
		]);
		for (const id of ["call-b", "call-a"]) session.appendMessage({
			role: "toolResult", toolName: "read", toolCallId: id, isError: false,
			content: [{ type: "text", text: `Result of ${id}` }], timestamp,
		});
		const down = "\x1b[B";
		const c = command(session, [[down, enter], [down, down, enter]]);
		await c.invoke();
		const transcript = copied();
		const parts = ["Before calls", "Tool call: read [call-a]", "Between calls", "Tool call: read [call-b]", "Result of call-b", "Result of call-a"];
		const positions = parts.map((part) => transcript.indexOf(part));
		expect(positions.every((position) => position >= 0)).toBe(true);
		expect(positions).toEqual([...positions].sort((a, b) => a - b));
		expect(transcript).not.toContain("Not selected");
	});

	it("distinguishes duplicate messages by ID and does not permit an end before the start", async () => {
		const session = SessionManager.inMemory();
		const first = user(session, "Same text");
		const second = user(session, "Same text");
		user(session, "Later");
		const c = command(session, [[second, enter], (picker) => {
			picker.handleInput!(first);
			expect(picker.render(100).join("\n")).toContain("No matching messages");
			picker.handleInput!(enter); // No match must not silently copy anything.
			picker.handleInput!(clear);
			picker.handleInput!(enter);
		}]);
		await c.invoke();
		expect(copied()).toContain(`user [${second}]`);
		expect(copied()).not.toContain(first);
		expect(copied()).not.toContain("Later");
	});

	it("includes system changes, custom messages, bash executions and recorded summary roles", async () => {
		const session = SessionManager.inMemory();
		session.appendMessage({ role: "system", content: "", sections: { preamble: "System instructions" }, toolsRemoved: [{ name: "write" }], timestamp });
		const first = user(session, "Starting");
		session.appendCustomMessageEntry("checkpoint", "Custom context", false, { useful: true });
		session.appendMessage({ role: "bashExecution", command: "echo hello", output: "hello\n", exitCode: 0, cancelled: false, truncated: false, timestamp });
		session.appendCompaction("Compaction context", first, 1000);
		session.branchWithSummary(session.getLeafId(), "Branch context");
		user(session, "Finish here");
		const c = command(session, [[enter], ["finish here", enter]]);
		await c.invoke();
		const transcript = copied();
		expect(transcript.match(/^## .+$/gm)?.map((line) => line.split(" ")[2])).toEqual([
			"system", "user", "custom", "bashExecution", "compactionSummary", "branchSummary", "user",
		]);
		for (const included of ["System instructions", '"toolsRemoved"', "Custom context", '"display": false', "echo hello", "hello\n", '"exitCode": 0', "Compaction context", "Branch context", "Finish here"]) {
			expect(transcript).toContain(included);
		}
	});

	it("preserves image-only, redacted thinking, empty and failed assistant messages without copying image blobs", async () => {
		const session = SessionManager.inMemory();
		session.appendMessage({ role: "user", content: [{ type: "image", mimeType: "image/png", data: "IMAGE_BLOB" }], timestamp });
		assistant(session, [{ type: "thinking", thinking: "", redacted: true, thinkingSignature: "OPAQUE_SIGNATURE" }]);
		session.appendMessage({ role: "assistant", content: [], timestamp, api: "anthropic-messages", provider: "anthropic", model: "test-model", usage, stopReason: "error", errorMessage: "Provider failed" });
		const c = command(session, [[enter], ["provider failed", enter]]);
		await c.invoke();
		const transcript = copied();
		expect(transcript).toContain("[Image: image/png; base64 data omitted]");
		expect(transcript).toContain("Thinking (redacted)");
		expect(transcript).toContain('"stopReason": "error"');
		expect(transcript).toContain("Provider failed");
		expect(transcript).not.toContain("IMAGE_BLOB");
		expect(transcript).not.toContain("OPAQUE_SIGNATURE");
	});

	it("leaves the clipboard unchanged when the end selection is cancelled", async () => {
		const session = SessionManager.inMemory();
		user(session, "A message");
		const c = command(session, [[enter], [escape]]);
		await c.invoke();
		expect(copyToClipboard).not.toHaveBeenCalled();
		expect(c.notify).not.toHaveBeenCalled();
	});

	it("reports a clipboard failure without a success notice", async () => {
		const session = SessionManager.inMemory();
		user(session, "A message");
		vi.mocked(copyToClipboard).mockRejectedValue(new Error("Clipboard unavailable"));
		const c = command(session, [[enter], [enter]]);
		await c.invoke();
		expect(c.notify).toHaveBeenCalledOnce();
		expect(c.notify).toHaveBeenCalledWith(expect.stringContaining("Clipboard unavailable"), "error");
	});
});

describe("/copy", () => {
	it("copies the last assistant text like Pi, excluding thinking and tool calls", async () => {
		const session = SessionManager.inMemory();
		assistant(session, [{ type: "text", text: "Older reply" }]);
		assistant(session, [
			{ type: "thinking", thinking: "Private reasoning" },
			{ type: "text", text: "  Last " },
			{ type: "toolCall", id: "call", name: "bash", arguments: { command: "echo tool" } },
			{ type: "text", text: "response  \n" },
		]);
		user(session, "Latest user input");
		const c = command(session);
		await c.invoke("");
		expect(copied()).toBe("Last response");
		expect(c.custom).not.toHaveBeenCalled();
		expect(c.notify).toHaveBeenCalledWith("Copied last agent message to clipboard", "info");
	});

	it("skips an empty aborted response, but does not skip a tool-only response", async () => {
		const session = SessionManager.inMemory();
		assistant(session, [{ type: "text", text: "Previous response" }]);
		session.appendMessage({ role: "assistant", content: [], stopReason: "aborted", api: "anthropic-messages", provider: "anthropic", model: "test", timestamp, usage });
		await command(session).invoke("");
		expect(copied()).toBe("Previous response");
		vi.mocked(copyToClipboard).mockClear();
		assistant(session, [{ type: "toolCall", id: "call", name: "read", arguments: {} }]);
		const c = command(session);
		await c.invoke("");
		expect(copyToClipboard).not.toHaveBeenCalled();
		expect(c.notify).toHaveBeenCalledWith("No agent messages to copy yet.", "warning");
	});

	it("rejects extra arguments without copying", async () => {
		const c = command(SessionManager.inMemory());
		await c.invoke("message extra");
		expect(c.notify).toHaveBeenCalledWith("Usage: /copy [message|range|block|edit]", "warning");
		expect(c.custom).not.toHaveBeenCalled();
		expect(copyToClipboard).not.toHaveBeenCalled();
	});

	it("rejects non-TUI use before opening a picker or copying", async () => {
		const c = command(SessionManager.inMemory(), [], "rpc");
		await expect(c.invoke()).rejects.toThrow("/copy requires TUI mode");
		expect(c.custom).not.toHaveBeenCalled();
		expect(copyToClipboard).not.toHaveBeenCalled();
	});
});

describe("/copy message", () => {
	it("copies a visible thread return without hidden prompts or metadata", async () => {
		const session = SessionManager.inMemory();
		session.appendCustomMessageEntry("discussion-threads.return", "#10 settled\nOpen: narrow panes", true);
		session.appendCustomMessageEntry("discussion-threads.handoff", "Internal request", false);
		await command(session, [[enter]]).invoke("message");
		expect(copied()).toBe("#10 settled\nOpen: narrow panes");
	});

	it("searches raw user and assistant text across the active branch without copying metadata", async () => {
		const session = SessionManager.inMemory();
		const root = user(session, "First user");
		const target = assistant(session, [
			{ type: "thinking", thinking: "Do not copy thinking" },
			{ type: "text", text: "  Original " }, { type: "text", text: "assistant text  \n" },
			{ type: "toolCall", id: "call", name: "read", arguments: {} },
		]);
		session.appendContextEdit(target, { content: "Rewritten assistant" });
		session.appendCompaction("Summary", target, 1000);
		for (let i = 0; i < 100; i++) user(session, `Later message ${i}`);
		const leaf = session.getLeafId();
		session.branch(root);
		assistant(session, [{ type: "text", text: "Abandoned assistant" }]);
		session.branch(leaf!);
		const before = JSON.stringify(session.getEntries());
		const c = command(session, [(picker) => {
			picker.handleInput!("abandoned");
			expect(picker.render(100).join("\n")).toContain("No matching messages");
			picker.handleInput!(clear);
			picker.handleInput!("assistant original text");
			picker.handleInput!(enter);
		}]);
		await c.invoke("message");
		expect(copied()).toBe("  Original assistant text  \n");
		expect(JSON.stringify(session.getEntries())).toBe(before);
		expect(session.getLeafId()).toBe(leaf);
	});

	it("reports a branch without user or assistant text", async () => {
		const session = SessionManager.inMemory();
		user(session, "   ");
		session.appendCustomMessageEntry("custom", "Not user or assistant", true);
		session.appendMessage({ role: "user", content: [{ type: "image", data: "opaque", mimeType: "image/png" }], timestamp });
		const c = command(session);
		await c.invoke("message");
		expect(c.notify).toHaveBeenCalledWith("No messages on the active branch to copy", "warning");
		expect(c.custom).not.toHaveBeenCalled();
		expect(copyToClipboard).not.toHaveBeenCalled();
	});
});

describe("/copy block", () => {
	it("copies one fence directly without treating its quote markers as blockquotes", async () => {
		const session = SessionManager.inMemory();
		assistant(session, [{ type: "text", text: "Intro\n\n~~~sh\n> literal\n  indented  \n~~~" }]);
		const c = command(session);
		await c.invoke("block");
		expect(copied()).toBe("> literal\n  indented  ");
		expect(c.custom).not.toHaveBeenCalled();
	});

	it("labels multiple blocks with a compact type or language and content preview", async () => {
		const session = SessionManager.inMemory();
		assistant(session, [{ type: "text", text: "\n\n```ts\nrun()\n```\n\n> **Check first**\n> Then continue." }]);
		const c = command(session, [(picker) => {
			const screen = picker.render(140).join("\n");
			for (const part of ["ts", "run()", "Quote", "**Check first**"]) expect(screen).toContain(part);
			picker.handleInput!("\x1b[B");
			picker.handleInput!(enter);
		}]);
		await c.invoke("block");
		expect(copied()).toBe("**Check first**\nThen continue.");
	});

	it("does not search older replies or other branches when the last reply has no blocks", async () => {
		const session = SessionManager.inMemory();
		const first = assistant(session, [{ type: "text", text: "```\nolder\n```" }]);
		assistant(session, [
			{ type: "text", text: "No blocks here" },
			{ type: "thinking", thinking: "```\nprivate\n```" },
			{ type: "toolCall", id: "bash", name: "bash", arguments: { command: "echo tool" } },
		]);
		const leaf = session.getLeafId();
		session.branch(first);
		assistant(session, [{ type: "text", text: "> Abandoned" }]);
		session.branch(leaf!);
		const c = command(session);
		await c.invoke("block");
		expect(c.notify).toHaveBeenCalledWith("No fenced code blocks or blockquotes in the last assistant message", "warning");
		expect(c.custom).not.toHaveBeenCalled();
		expect(copyToClipboard).not.toHaveBeenCalled();
	});
});
