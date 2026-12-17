import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Canvas } from "./canvas.ts";
import { CANVAS_LABEL, planCanvas } from "./rex-sidebar.ts";

/** Each Pi publishes only its own live state. The tab's viewer can outlive any publisher. */
export function canvasPane(initial: Canvas, block: string, report: (error: Error) => void) {
	if (!/^block:[\w-]+$/.test(block)) throw new Error("Invalid Rex block.");
	const directory = join(tmpdir(), `pi-canvas-${process.getuid!()}`);
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	const info = lstatSync(directory);
	if (!info.isDirectory() || info.uid !== process.getuid!() || (info.mode & 0o077)) {
		throw new Error("Canvas socket directory must be private.");
	}
	const path = join(directory, block);
	const temporary = join(directory, randomUUID());
	let current = initial;
	let closed = false;
	let inode: number | undefined;
	const clients = new Set<Socket>();
	const send = (socket: Socket) => socket.write(`${JSON.stringify(current)}\n`);
	const server = createServer(socket => {
		clients.add(socket);
		socket.resume();
		socket.on("error", () => socket.destroy());
		socket.on("close", () => clients.delete(socket));
		send(socket);
	});
	server.on("error", report);
	server.unref();
	server.listen(temporary, () => {
		if (closed) return;
		try {
			// Atomic replacement also handles stale sockets after a crash or /reload.
			inode = lstatSync(temporary).ino;
			renameSync(temporary, path);
		} catch (error) {
			report(error instanceof Error ? error : new Error(String(error)));
		}
	});
	return {
		update(canvas: Canvas) {
			current = canvas;
			for (const client of clients) send(client);
		},
		async open(cwd: string) {
			const rex = promisify(execFile);
			const { stdout } = await rex("rex", ["--autostart=false", "window", "inspect", "--json"], { timeout: 10000 });
			if (closed) return;
			const window: unknown = JSON.parse(stdout);
			if (!window || typeof window !== "object" || !("window_id" in window)) throw new Error("Invalid Rex window.");
			const target = planCanvas({ ...window }, block);
			if (!target) return;
			// Use one authoritative layout and revision for the placement and duplicate guard.
			// Closing the sidebar advances the revision, allowing an immediate reopen.
			const result = await rex("rex", ["--autostart=false", "api", "call", "-s", target.session, "session.view"], { timeout: 10000 });
			if (closed) return;
			const view: unknown = JSON.parse(result.stdout);
			if (!view || typeof view !== "object" || !("windows" in view) || !Array.isArray(view.windows) ||
				!("revision" in view) || !Number.isSafeInteger(view.revision)) throw new Error("Invalid Rex view.");
			const tab = view.windows.find(item => item?.window_id === window.window_id);
			const plan = planCanvas({ ...tab, session_id: target.session }, block);
			if (!plan) return;
			const script = fileURLToPath(new URL("./canvas-view.ts", import.meta.url));
			const options = { cwd, shell: "none", command: [process.execPath, script, directory] };
			await rex("rex", ["--autostart=false", "api", "call", "session.new_split", JSON.stringify({
				session_id: plan.session, anchor_id: plan.anchor, direction: "horizontal", ratio: 0.72,
				side: "after", focus: false, idempotency_key: `canvas:${window.window_id}:${view.revision}`,
				layout: { block: { label: CANVAS_LABEL, flavor: "com.superlogical.terminal.shell", options } },
			})], { timeout: 10000 });
		},
		close() {
			closed = true;
			for (const client of clients) client.destroy();
			server.close();
			if (inode !== undefined && lstatSync(path, { throwIfNoEntry: false })?.ino === inode) rmSync(path, { force: true });
		},
	};
}
