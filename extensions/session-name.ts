import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { NAME_HINT, nameSession } from "../support/session-name.ts";

/** A name without a matching ownership record belongs to the user. */
export default function sessionName(pi: ExtensionAPI) {
	let active: ExtensionContext | undefined;
	pi.on("session_start", (_event, ctx) => { active = ctx; });
	pi.on("session_shutdown", () => { active = undefined; });
	pi.events.on(NAME_HINT, name => {
		if (active && typeof name === "string") nameSession(pi, active, name, "workflow");
	});
}
