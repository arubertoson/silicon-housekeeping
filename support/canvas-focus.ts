import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";

/** Subscribe before reading focus so a switch during startup isn't lost. */
export function watchFocus(change: (block?: string) => void, unavailable: () => void) {
	const controller = new AbortController();
	const { signal } = controller;
	let checking = false;
	let pending = false;
	let subscribed = false;

	function stop() {
		if (signal.aborted) return;
		controller.abort();
	}

	function failed() {
		if (signal.aborted) return;
		stop();
		unavailable();
	}

	function refresh() {
		if (checking) {
			pending = true;
			return;
		}
		checking = true;
		execFile("rex", ["--autostart=false", "window", "inspect", "--json"], { timeout: 5000, signal }, (error, stdout) => {
			checking = false;
			if (signal.aborted) return;
			if (pending) {
				pending = false;
				return refresh();
			}
			let view: unknown;
			try {
				view = error ? undefined : JSON.parse(stdout);
			} catch {
				return failed();
			}
			if (!view || typeof view !== "object" || !("session_id" in view) || typeof view.session_id !== "string" ||
				!("focused_block_id" in view) || typeof view.focused_block_id !== "string") return failed();
			if (!subscribed) {
				subscribed = true;
				const events = spawn("rex", ["--autostart=false", "events", "-s", view.session_id, "--json"],
					{ stdio: ["ignore", "pipe", "ignore"], signal });
				events.on("error", failed);
				events.on("exit", failed);
				const input = createInterface({ input: events.stdout });
				input.once("line", refresh);
				input.on("line", line => {
					if (!signal.aborted && line.includes('"type":"session_view_changed"')) refresh();
				});
			}
			change(view.focused_block_id);
		});
	}
	refresh();
	return stop;
}
