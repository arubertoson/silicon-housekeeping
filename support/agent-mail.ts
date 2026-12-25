import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const helper = fileURLToPath(new URL("./pi_receive.lua", import.meta.url));
const clientId = /^client:[\w-]+$/;
const maxBytes = 16_384;
const mergeTimeout = 300_000;
// Leave space for Rex's envelope, including escaping by its JSON encoder.
const maxBriefBytes = 900_000;
export type Reply = (brief?: string) => void;
// JSON can expand each control byte to a six-character Unicode escape.
const maxFrame = 6 * maxBytes + 1024;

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

/** A registration lives only as long as this session's Rex connection. */
export function receiveMail(identity: () => Identity, enqueue: (message: string) => boolean, disconnected: () => void,
	marker: string = randomUUID(), prepare?: (reply: Reply) => void) {
	const registration = randomUUID();
	const child = spawn("rex", ["--autostart=false", "do", "--all", "--fail-fast", helper, `marker=${marker}`, `uid=${process.getuid?.() ?? -1}`], {
		stdio: ["pipe", "pipe", "ignore"],
	});
	let address: string | undefined;
	let stopped = false;
	let buffer = "";
	let exporting: { id: string; expires: number; response?: { brief?: string; error?: string } } | undefined;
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
					exporting.response = !brief ? { error: "Source busy or no brief produced. Nothing merged." }
						: Buffer.byteLength(JSON.stringify(brief)) > maxBriefBytes ? { error: "Brief too large for Rex. Nothing merged." }
						: { brief };
				});
			}
			return;
		}
		if (frame.export_status === true) {
			if (!exporting || exporting.id !== id) return fail();
			const response = exporting.response;
			const pending = !response && Date.now() < exporting.expires;
			if (!pending) exporting = undefined;
			child.stdin.write(JSON.stringify({ id, pending, ...response }) + "\n");
			return;
		}
		if (typeof message !== "string") return fail();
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
	return { close, registration, get address() { return address; } };
}

/** Use a fresh requester connection so cancellation also invalidates the return route. */
export async function requestBrief(to: string, signal: AbortSignal) {
	if (!validAddress(to)) throw new Error("Invalid merge source.");
	const [source, registration] = to.split("/");
	const script = fileURLToPath(new URL("./pi_merge.lua", import.meta.url));
	const args = ["--autostart=false", "do", "--all", "--fail-fast", script, `source=${source}`, `registration=${registration}`];
	const { stdout } = await promisify(execFile)("rex", args, {
		timeout: mergeTimeout, killSignal: "SIGKILL", maxBuffer: 1024 * 1024, signal,
	});
	const result: unknown = JSON.parse(stdout);
	if (record(result) && typeof result.brief === "string") return result.brief;
	throw new Error(record(result) && typeof result.error === "string" ? label(result.error) : "Incomplete Rex transfer. Nothing merged.");
}

/** Launch-only return address, not the current Pi's own registration. */
export const RETURN_CHANNEL = "silicon-housekeeping:launching-inbox";

/** Send only to the launcher of this conversation, never a peer selected by name. */
export async function sendToLauncher(pi: ExtensionAPI, session: string, report: string, signal?: AbortSignal) {
	let parent: string | undefined;
	pi.events.emit(RETURN_CHANNEL, (owner: string, address: string) => {
		if (owner === session) parent = address;
	});
	if (!parent) return "No launching Pi address.";
	try {
		return await sendMail(parent, report, signal);
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}

export const RECEIVED = "Received in recipient inbox for review.";

/** Only an acknowledgment from the addressed Rex client confirms enqueue. */
export function sendMail(to: string, message: string, signal?: AbortSignal): Promise<string> {
	if (!validAddress(to)) throw new Error("Use an exact recipient from agent_list.");
	const [client, registration] = to.split("/");
	if (!message.trim() || Buffer.byteLength(message) > maxBytes) throw new Error("Send 1–16384 bytes of nonblank text.");
	signal?.throwIfAborted();
	return new Promise((resolve) => {
		const uncertain = "Delivery uncertain. Check the recipient inbox before resending. Do not retry automatically.";
		const child = execFile("rex", ["--autostart=false", "api", "call", "client.perform", "-"],
			{ timeout: 6000, maxBuffer: 8192, signal }, (error, stdout, stderr) => {
				if (error) {
					const unavailable = /code=(?:not_found|client_unavailable)\b/.test(stderr);
					return resolve(unavailable ? "Recipient is no longer available." : uncertain);
				}
				let reply: unknown;
				try {
					reply = JSON.parse(stdout);
				} catch {
					return resolve(uncertain);
				}
				if (!record(reply) || reply.performed_by !== client || !record(reply.result)) return resolve(uncertain);
				if (reply.result.received === false) return resolve("Recipient refused delivery (stale address, invalid report or full inbox).");
				resolve(reply.result.received === true ? RECEIVED : uncertain);
			});
		child.stdin?.on("error", () => resolve(uncertain));
		child.stdin?.end(JSON.stringify({ client_id: client, action: "pi.receive", timeout_ms: 4000, args: { registration, message } }));
	});
}
