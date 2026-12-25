import { lstatSync, mkdirSync } from "node:fs";
import { createConnection, createServer } from "node:net";

/** A connection requests exactly one export. No prompt or reply address crosses the wire. */
export const EXPORT_CHANNEL = "silicon-housekeeping:export-threads";
export type Reply = (brief?: string) => void;

// Rex supplies live registrations. Keep briefs off the review-only, size-limited
// mail channel and restrict automatic exports to the same local OS user.
function endpoint(registration: string) {
	if (!/^[a-f0-9-]{36}$/.test(registration) || !process.getuid) throw new Error("Invalid merge endpoint.");
	const uid = process.getuid();
	const dir = `/tmp/pi-threads-${uid}`;
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const stat = lstatSync(dir);
	if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077)) throw new Error("Unsafe merge directory.");
	return `${dir}/${registration}.sock`;
}

const timeout = 300_000;

/** Owned by the inbox registration, including across reloads. */
export function serveBriefs(registration: string, request: (reply: Reply) => void) {
	const server = createServer(socket => {
		socket.on("error", () => socket.destroy());
		socket.setTimeout(timeout, () => socket.destroy());
		request(brief => socket.end(JSON.stringify(brief ?? null)));
	});
	server.on("error", () => server.close());
	server.listen(endpoint(registration)).unref();
	return () => server.close();
}

/** Only a complete response from the selected registration can start an import. */
export async function requestBrief(address: string, signal: AbortSignal) {
	const socket = createConnection({ path: endpoint(address.split("/")[1]), signal });
	socket.setTimeout(timeout, () => socket.destroy(new Error("Thread export timed out.")));
	socket.setEncoding("utf8");
	let data = "";
	for await (const chunk of socket) data += chunk;
	const brief: unknown = JSON.parse(data);
	if (typeof brief !== "string") throw new Error("Source busy or no brief produced. Nothing merged.");
	return brief;
}
