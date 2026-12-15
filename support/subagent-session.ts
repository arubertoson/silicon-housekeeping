import { parseSessionEntries, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { open } from "node:fs/promises";

/** A child owns its file until disposal. The ID prevents forks inheriting ownership. */
export const SUBAGENT_OWNER = "silicon-housekeeping:subagent-owner";

/** Check again after Rex lookup, including for direct `session` launches. */
export function assertResumable(file: string, selectedId?: string): void {
	const entries = parseSessionEntries(readFileSync(file, "utf8"));
	const header = entries[0];
	if (header?.type !== "session" || !header.id || (selectedId && header.id !== selectedId)) {
		throw new Error("The selected Pi session is invalid or has changed.");
	}
	const owner = entries.findLast((entry) => entry.type === "custom" && entry.customType === SUBAGENT_OWNER);
	if (owner?.type === "custom" && owner.data === header.id) {
		throw new Error("This subagent has not released its session. Wait for it to finish.");
	}
}

interface ChildConversation {
	id: string;
	file: string;
	label: string;
}

/** Use settled tool results, not progress updates or ordinary forks with the same parent. */
export async function completedSubagents(manager: ExtensionContext["sessionManager"]): Promise<ChildConversation[]> {
	const parent = manager.getSessionFile();
	if (!parent) return [];
	const children: ChildConversation[] = [];
	for (const entry of manager.getEntries().toReversed()) {
		if (entry.type !== "message" || entry.message.role !== "toolResult" || entry.message.toolName !== "subagent") continue;
		const details: unknown = entry.message.details;
		if (!details || typeof details !== "object" || !("results" in details) || !Array.isArray(details.results)) continue;
		for (const result of details.results) {
			if (!result || (result.status !== "succeeded" && result.status !== "failed") || typeof result.task !== "string" ||
				typeof result.sessionFile !== "string" || typeof result.sessionId !== "string") continue;
			// A fork inherits tool results from the source, not ownership of its children.
			// Read only the header; a large batch can have many MB of transcripts.
			const file = await open(result.sessionFile, "r").catch(() => undefined);
			if (!file) continue;
			try {
				for await (const line of file.readLines()) {
					const [header] = parseSessionEntries(line);
					if (header?.type === "session" && header.parentSession === parent && header.id === result.sessionId) {
						children.push({ id: header.id, file: result.sessionFile, label: `${result.status} · ${result.task}` });
					}
					break;
				}
			} finally {
				await file.close();
			}
		}
	}
	return children;
}
