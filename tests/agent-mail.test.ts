import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, it, vi } from "vitest";
import { listPeers, receiveMail, sendMail, takeParent } from "../support/agent-mail.ts";

const rex = process.env.PATH?.split(delimiter).map(dir => join(dir, "rex")).find(existsSync);

it.skipIf(!rex)("Rex acknowledges only enqueue at the exact live Pi registration", async () => {
	const home = mkdtempSync(join(tmpdir(), "pi-mail-"));
	const socket = join(home, "server.sock");
	for (const name of Object.keys(process.env)) {
		if (name.startsWith("REX_")) vi.stubEnv(name, undefined);
	}
	for (const name of ["HOME", "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"]) {
		vi.stubEnv(name, name === "HOME" ? home : join(home, name));
	}
	const server = spawn(rex!, ["server", "run", "--listen", socket, "--state-dir", join(home, "server")], { stdio: "ignore" });
	const exited = once(server, "exit");
	const inboxes: ReturnType<typeof receiveMail>[] = [];
	try {
		await vi.waitFor(() => expect(existsSync(socket)).toBe(true));
		writeFileSync(join(home, "rex"), `#!/bin/sh\nexec "$TEST_REX" --autostart=false -S "$HOME/server.sock" "$@"\n`, { mode: 0o755 });
		vi.stubEnv("TEST_REX", rex);
		vi.stubEnv("PATH", home);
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
		server.kill();
		await exited;
		vi.unstubAllEnvs();
		rmSync(home, { recursive: true, force: true });
	}
});
