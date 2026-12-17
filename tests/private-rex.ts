import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";

const rex = process.env.PATH?.split(delimiter).map(dir => join(dir, "rex")).find(existsSync);
export const rexTest = it.skipIf(!rex);

/** Route all Rex subprocesses to a disposable server until this test finishes. */
export async function privateRex() {
	const home = mkdtempSync(join(tmpdir(), "pi-rex-"));
	const socket = join(home, "server.sock");
	for (const name of Object.keys(process.env)) {
		if (name.startsWith("REX_")) vi.stubEnv(name, undefined);
	}
	for (const name of ["HOME", "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"]) {
		vi.stubEnv(name, name === "HOME" ? home : join(home, name));
	}
	const server = spawn(rex!, ["server", "run", "--listen", socket, "--state-dir", join(home, "server")], { stdio: "ignore" });
	const exited = once(server, "exit");
	onTestFinished(async () => {
		server.kill();
		await exited;
		vi.unstubAllEnvs();
		rmSync(home, { recursive: true, force: true });
	});
	await vi.waitFor(() => expect(existsSync(socket)).toBe(true));
	writeFileSync(join(home, "rex"), `#!/bin/sh\nexec "$TEST_REX" --autostart=false -S "$HOME/server.sock" "$@"\n`, { mode: 0o755 });
	vi.stubEnv("TEST_REX", rex);
	vi.stubEnv("PATH", home);
	return server;
}
