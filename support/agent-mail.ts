import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const helper = fileURLToPath(new URL("./pi_receive.lua", import.meta.url));
const clientId = /^client:[\w-]+$/;
const maxBytes = 16_384;
// JSON can expand each control byte to a six-character Unicode escape.
const maxFrame = 6 * maxBytes + 1024;

interface Address {
	client: string;
	registration: string;
}

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Consume a launch-only address so shells and unrelated Pi processes cannot inherit it. */
export function takeParent(): Address | undefined {
	const raw = process.env.PI_AGENT_PARENT;
	delete process.env.PI_AGENT_PARENT;
	if (!raw) return;
	const [client, registration, ...extra] = raw.split("/");
	if (!extra.length && clientId.test(client) && /^[a-f0-9-]{36}$/.test(registration)) return { client, registration };
}

/** A registration lives only as long as this session's Rex connection. */
export function receiveMail(enqueue: (message: string) => boolean, disconnected: () => void) {
	const registration = randomUUID();
	const child = spawn("rex", ["--autostart=false", "do", "--all", "--fail-fast", helper, `marker=${randomUUID()}`], {
		stdio: ["pipe", "pipe", "ignore"],
	});
	let address: string | undefined;
	let stopped = false;
	let buffer = "";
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
		if (!address || typeof id !== "string" || typeof message !== "string") return fail();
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

/** Only an acknowledgment from the addressed Rex client confirms enqueue. */
export function sendMail(parent: Address, message: string, signal?: AbortSignal): Promise<string> {
	if (!message.trim() || Buffer.byteLength(message) > maxBytes) throw new Error("Send 1–16384 bytes of nonblank text.");
	signal?.throwIfAborted();
	return new Promise((resolve) => {
		const uncertain = "Delivery uncertain. Check the parent inbox before resending. Do not retry automatically.";
		const child = execFile("rex", ["--autostart=false", "api", "call", "client.perform", "-"],
			{ timeout: 6000, maxBuffer: 8192, signal }, (error, stdout, stderr) => {
				if (error) {
					const unavailable = /code=(?:not_found|client_unavailable)\b/.test(stderr);
					return resolve(unavailable ? "Parent is no longer available." : uncertain);
				}
				let reply: unknown;
				try {
					reply = JSON.parse(stdout);
				} catch {
					return resolve(uncertain);
				}
				if (!record(reply) || reply.performed_by !== parent.client || !record(reply.result)) return resolve(uncertain);
				if (reply.result.received === false) return resolve("Parent refused delivery (stale address, invalid report or full inbox).");
				resolve(reply.result.received === true ? "Received in parent inbox for review." : uncertain);
			});
		child.stdin?.on("error", () => resolve(uncertain));
		child.stdin?.end(JSON.stringify({ client_id: parent.client, action: "pi.receive", timeout_ms: 4000,
			args: { registration: parent.registration, message } }));
	});
}
