import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, vi } from "vitest";
import { privateRex, rexTest } from "./private-rex.ts";

rexTest("hide needs a landing pane in this session and detaches only the invoking Pi", async () => {
	await privateRex();
	const rex = (...args: string[]) => execFileSync("rex", args, { encoding: "utf8" }).trim();
	const script = fileURLToPath(new URL("../support/pi_hide.lua", import.meta.url));
	// Use a real terminal and the native Pi OSC 7501 record, without a model.
	const session = rex("new", "project", "--shell", "none", "--", "/bin/sh", "-c",
		String.raw`printf '\033]7501;state=working:app=pi\007'; echo $$; read input; echo "got:$input"; read more`);
	const view = () => JSON.parse(rex("api", "call", "-s", session, "session.view"));
	const pane = view().windows[0].focused_block_id;
	const capture = () => rex("capture", "-b", pane, "--trim");
	await vi.waitFor(() => expect(capture()).toMatch(/^\d+$/));
	const pid = capture();
	const hide = (owner: string) => rex("do", "-b", pane, script, `pane=${pane}`, `pid=${owner}`);
	rex("new", "unrelated", "--shell", "none", "--", "/bin/sh");
	expect(hide(pid)).toContain("last pane");
	const landing = rex("split", "-s", session, "--focus=false", "--shell", "none", "--", "/bin/sh");
	expect(hide("0")).toContain("Cannot verify");
	expect(hide(pid)).toBe("detached");
	expect(view().windows[0].focused_block_id).toBe(landing);
	rex("send", "-b", pane, "hello\n");
	await vi.waitFor(() => expect(capture()).toContain("got:hello"));
});
