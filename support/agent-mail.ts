import { RECEIVED, type Delivery, type InitialPrompt, type Reply } from "./communication.ts";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const helper = fileURLToPath(new URL("./pi_receive.lua", import.meta.url));
const clientId = /^client:[\w-]+$/;
const maxBytes = 16_384;
const mergeTimeout = 300_000;
// Leave space for Rex's envelope, including escaping by its JSON encoder.
const maxPayloadBytes = 900_000;
const maxFrame = 1024 * 1024;

interface Identity {
	project: string;
	conversation: string;
}

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Consume a launch-only address so shells and unrelated Pi processes cannot inherit it. */
export function takeParent(): string | undefined {
	const raw = process.env.PI_AGENT_PARENT;
	delete process.env.PI_AGENT_PARENT;
	if (raw && validAddress(raw)) return raw;
}

function validAddress(raw: string) {
	const [client, registration, ...extra] = raw.split("/");
	return !extra.length && clientId.test(client) && /^[a-f0-9-]{36}$/.test(registration);
}

function label(value: string) {
	return value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").trim().slice(0, 120).toWellFormed();
}

/** Ask connected Rex helpers for current names, never routing by display text. */
export async function listPeers(self: string, signal?: AbortSignal, launch?: { marker: string; block: string }) {
	const script = fileURLToPath(new URL("./pi_peers.lua", import.meta.url));
	const args = ["--autostart=false", "do", script, `self=${self.split("/")[0]}`];
	if (launch) args.push(`marker=${launch.marker}`);
	const { stdout } = await promisify(execFile)("rex", args, { timeout: launch ? 10_000 : 5000, signal });
	const peers: Array<Identity & { to: string }> = [];
	for (const line of stdout.trim().split("\n")) {
		if (!line) continue;
		const peer: unknown = JSON.parse(line);
		if (!record(peer) || typeof peer.client !== "string" || typeof peer.registration !== "string" ||
			typeof peer.project !== "string" || typeof peer.conversation !== "string") continue;
		if (launch && peer.block !== launch.block) continue;
		const to = `${peer.client}/${peer.registration}`;
		if (!validAddress(to) || !clientId.test(peer.client)) continue;
		peers.push({ to, project: label(peer.project), conversation: label(peer.conversation) || "Untitled" });
	}
	return peers;
}

function fitsPayload(text: string) {
	// Budget six bytes per HTML-sensitive character escaped by Rex's JSON encoder.
	const encoded = JSON.stringify(text).replace(/[<>&\u2028\u2029]/g, "\\u0000");
	return Buffer.byteLength(encoded) <= maxPayloadBytes;
}

function briefResponse(brief?: string) {
	if (!brief) return { error: "Source busy or no brief produced. Nothing merged." };
	if (!fitsPayload(brief)) return { error: "Brief too large for Rex. Nothing merged." };
	return { brief };
}

/** A registration lives only as long as this session's Rex connection. */
export function receiveMail(identity: () => Identity, enqueue: (message: string) => boolean, disconnected: () => void,
	marker: string = randomUUID(), prepare?: (reply: Reply) => void, launch?: (prompt: InitialPrompt) => boolean) {
	const registration = randomUUID();
	const child = spawn("rex", ["--autostart=false", "do", "--all", "--fail-fast", helper, `marker=${marker}`, `uid=${process.getuid?.() ?? -1}`], {
		stdio: ["pipe", "pipe", "ignore"],
	});
	let address: string | undefined;
	let stopped = false;
	let buffer = "";
	let exporting: { id: string; expires: number; response?: ReturnType<typeof briefResponse> } | undefined;
	const watchdog = setTimeout(fail, 7000);
	function close() {
		if (stopped) return;
		stopped = true;
		address = undefined;
		clearTimeout(watchdog);
		process.off("exit", close);
		child.stdin.destroy();
		child.kill("SIGKILL");
	}
	function fail() {
		if (stopped) return;
		close();
		disconnected();
	}
	function handle(frame: unknown) {
		if (!record(frame)) return fail();
		watchdog.refresh();
		if (Object.keys(frame).length === 0) return;
		if (!address && typeof frame.client === "string" && clientId.test(frame.client)) {
			address = `${frame.client}/${registration}`;
			return;
		}
		const { id, message } = frame;
		if (!address || typeof id !== "string") return fail();
		if (frame.describe === true) {
			const { project, conversation } = identity();
			child.stdin.write(JSON.stringify({ id, registration, block: process.env.REX_BLOCK,
				project: label(project), conversation: label(conversation) }) + "\n");
			return;
		}
		if (frame.export === true) {
			const accepted = !!prepare && !exporting && frame.registration === registration;
			child.stdin.write(JSON.stringify({ id, accepted }) + "\n");
			if (accepted && prepare) {
				exporting = { id, expires: Date.now() + mergeTimeout };
				prepare(brief => {
					if (exporting?.id !== id) return;
					exporting.response = briefResponse(brief);
				});
			}
			return;
		}
		if (frame.export_status === true) {
			if (!exporting || exporting.id !== id) return fail();
			const response = exporting.response ?? (Date.now() >= exporting.expires ? { error: "Thread export timed out." } : undefined);
			const pending = !response;
			if (!pending) exporting = undefined;
			child.stdin.write(JSON.stringify({ id, pending, ...response }) + "\n");
			return;
		}
		if (typeof message !== "string") return fail();
		if (typeof frame.ticket === "string") {
			const received = frame.registration === registration && !!launch && !!message.trim() && fitsPayload(message) &&
				launch({ ticket: frame.ticket, message, title: typeof frame.title === "string" ? frame.title : undefined });
			child.stdin.write(JSON.stringify({ id, received }) + "\n");
			return;
		}
		const received = frame.registration === registration && Buffer.byteLength(message) <= maxBytes && enqueue(message);
		child.stdin.write(JSON.stringify({ id, received }) + "\n");
	}
	process.once("exit", close);
	child.once("error", fail);
	child.once("exit", fail);
	child.stdin.on("error", fail);
	child.stdout.on("error", fail);
	child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
		buffer += chunk;
		while (!stopped) {
			const end = buffer.indexOf("\n");
			if ((end < 0 ? buffer.length : end) > maxFrame) return fail();
			if (end < 0) return;
			try {
				handle(JSON.parse(buffer.slice(0, end)));
			} catch {
				return fail();
			}
			buffer = buffer.slice(end + 1);
		}
	});
	return { close, get address() { return address; } };
}

/** Use a fresh requester connection so cancellation also invalidates the return route. */
export async function requestBrief(to: string, signal: AbortSignal) {
	if (!validAddress(to)) throw new Error("Invalid merge source.");
	const [source, registration] = to.split("/");
	const script = fileURLToPath(new URL("./pi_merge.lua", import.meta.url));
	const args = ["--autostart=false", "do", "--all", "--fail-fast", "--for", "5m", script,
		`source=${source}`, `registration=${registration}`];
	let result: unknown;
	try {
		const { stdout } = await promisify(execFile)("rex", args, {
			timeout: mergeTimeout, killSignal: "SIGKILL", maxBuffer: 1024 * 1024, signal,
		});
		result = JSON.parse(stdout);
	} catch (cause) {
		signal.throwIfAborted();
		throw new Error("Rex transfer failed or timed out. Nothing merged.", { cause });
	}
	if (record(result) && typeof result.brief === "string") return result.brief;
	throw new Error(record(result) && typeof result.error === "string" ? label(result.error) : "Incomplete Rex transfer. Nothing merged.");
}

/** Only an acknowledgment from the addressed Rex client confirms delivery. */
function deliver(to: string, action: "pi.receive" | "pi.launch", payload: { message: string } | InitialPrompt, signal?: AbortSignal): Promise<Delivery> {
	if (!validAddress(to)) throw new Error("Use an exact recipient from agent_list.");
	const [client, registration] = to.split("/");
	signal?.throwIfAborted();
	return new Promise((resolve) => {
		const uncertain = "uncertain";
		const child = execFile("rex", ["--autostart=false", "api", "call", "client.perform", "-"],
			{ timeout: 6000, maxBuffer: 8192, signal }, (error, stdout, stderr) => {
				if (error) {
					const unavailable = /code=(?:not_found|client_unavailable)\b/.test(stderr);
					return resolve(unavailable ? "unavailable" : uncertain);
				}
				let reply: unknown;
				try {
					reply = JSON.parse(stdout);
				} catch {
					return resolve(uncertain);
				}
				if (!record(reply) || reply.performed_by !== client || !record(reply.result)) return resolve(uncertain);
				if (reply.result.received === false) return resolve("refused");
				resolve(reply.result.received === true ? "received" : uncertain);
			});
		child.stdin?.on("error", () => resolve(uncertain));
		child.stdin?.end(JSON.stringify({ client_id: client, action, timeout_ms: 4000, args: { registration, ...payload } }));
	});
}

/** A launch prompt has a one-use ticket, unlike reviewable inbox reports. */
export function sendPrompt(to: string, prompt: InitialPrompt, signal?: AbortSignal): Promise<Delivery> {
	if (!prompt.message.trim() || !fitsPayload(prompt.message)) return Promise.resolve("refused");
	return deliver(to, "pi.launch", prompt, signal);
}

/** Ordinary mail and thread returns always wait for inbox review. */
export async function sendMail(to: string, message: string, signal?: AbortSignal): Promise<string> {
	if (!message.trim() || Buffer.byteLength(message) > maxBytes) throw new Error("Send 1–16384 bytes of nonblank text.");
	switch (await deliver(to, "pi.receive", { message }, signal)) {
		case "received": return RECEIVED;
		case "refused": return "Recipient refused delivery (stale address, invalid report or full inbox).";
		case "unavailable": return "Recipient is no longer available.";
		case "uncertain": return "Delivery uncertain. Check the recipient inbox before resending. Do not retry automatically.";
	}
}
