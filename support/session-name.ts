import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

/** Workflows suggest titles; the naming extension owns precedence and persistence. */
export const NAME_HINT = "silicon-housekeeping:session-name";
const OWNER = "session-name.owner.v1";
type Kind = "provisional" | "automatic" | "workflow";

/** Keep picker labels single-line and bounded, including prompt-derived fallbacks. */
export function shortName(text: string) {
	return Array.from(text.slice(0, 512).replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim()).slice(0, 80).join("").trim();
}

/** Bind ownership to the exact session_info entry, not its spelling. Re-entering
 * even the same title manually makes it owner-controlled. */
export function ownership(ctx: ExtensionContext) {
	const entries = ctx.sessionManager.getEntries();
	const title = entries.findLast(entry => entry.type === "session_info");
	if (!title?.name?.trim()) return { kind: "missing", id: title?.id } as const;
	const marker = entries.findLast(entry => entry.type === "custom" && entry.customType === OWNER);
	const data = marker?.type === "custom" ? marker.data : undefined;
	if (data && typeof data === "object" && "entry" in data && data.entry === title.id && "kind" in data &&
		(data.kind === "automatic" || data.kind === "provisional" || data.kind === "workflow")) {
		return { kind: data.kind, id: title.id } as const;
	}
	return { kind: "manual", id: title.id } as const;
}

/** Forks deliberately start a new naming lineage, even with a copied manual name. */
export function nameSession(pi: ExtensionAPI, ctx: ExtensionContext, text: string, kind: Kind, fork = false) {
	const name = shortName(text);
	if (!name) return;
	const current = ownership(ctx);
	if (!fork && (current.kind === "manual" || (current.kind === "workflow" && kind !== "workflow") ||
		(kind === "provisional" && current.kind !== "missing"))) return;
	if (pi.getSessionName() !== name || fork) pi.setSessionName(name);
	const title = ctx.sessionManager.getEntries().findLast(entry => entry.type === "session_info");
	if (title?.name === name) pi.appendEntry(OWNER, { entry: title.id, kind });
}
