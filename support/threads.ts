import { Type, type Static } from "typebox";
import { Value } from "typebox/value";

const id = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const title = Type.String({ minLength: 1, maxLength: 160, pattern: "\\S" });
const prose = Type.String({ maxLength: 800 });
const summary = Type.String({ minLength: 1, maxLength: 160, pattern: "\\S", description: "One short line about where the discussion left off." });
const thread = Type.Object({ id, title, summary: Type.Optional(summary) }, { additionalProperties: false });
const addition = Type.Object({ title, summary }, { additionalProperties: false });
const revision = Type.Object({ id, title: Type.Optional(title), summary: Type.Optional(summary) },
	{ additionalProperties: false, minProperties: 2 });
const snapshot = Type.Object({
	nextId: id, threads: Type.Array(thread), focus: Type.Optional(id), reflection: prose, recommendation: prose,
}, { additionalProperties: false });

/** A branch-local snapshot. Only the extension assigns thread numbers. */
export type Threads = Static<typeof snapshot>;
export const THREADS_ENTRY = "discussion-threads.v1";

/** One atomic edit. Omitting a field leaves it alone. */
export const threadChanges = Type.Object({
	add: Type.Optional(Type.Array(Type.Union([addition, title]), { description: "New threads with title and summary, numbered from nextId." })),
	update: Type.Optional(Type.Array(revision)),
	merge: Type.Optional(Type.Array(Type.Object({ from: id, into: id }, { additionalProperties: false }))),
	remove: Type.Optional(Type.Array(id)),
	focus: Type.Optional(Type.Union([id, Type.Null()], { description: "Thread number after edits, or null to clear." })),
	reflection: Type.Optional(prose),
	recommendation: Type.Optional(prose),
}, { additionalProperties: false, minProperties: 1 });

export function emptyThreads(): Threads {
	return { nextId: 1, threads: [], reflection: "", recommendation: "" };
}

/** Reject corrupt snapshots rather than silently rolling back to an older version. */
export function readThreads(value: unknown): Threads {
	if (!Value.Check(snapshot, value)) throw new Error("Invalid thread snapshot.");
	const ids = new Set(value.threads.map(item => item.id));
	if (ids.size !== value.threads.length || value.threads.some(item => item.id >= value.nextId) ||
		(value.focus !== undefined && !ids.has(value.focus))) throw new Error("Invalid thread numbers.");
	return value;
}

export function applyChanges(current: Threads, changes: Static<typeof threadChanges>): Threads {
	if (!Value.Check(threadChanges, changes)) throw new Error("Invalid thread update.");
	const next = structuredClone(current);
	const find = (number: number) => {
		const item = next.threads.find(candidate => candidate.id === number);
		if (!item) throw new Error(`Unknown thread ${number}.`);
		return item;
	};
	for (const item of changes.add ?? []) {
		const id = next.nextId++;
		next.threads.push(typeof item === "string" ? { id, title: item.trim() }
			: { id, title: item.title.trim(), summary: item.summary.trim() });
	}
	for (const item of changes.update ?? []) {
		const target = find(item.id);
		if (item.title !== undefined) target.title = item.title.trim();
		if (item.summary !== undefined) target.summary = item.summary.trim();
	}
	for (const { from, into } of changes.merge ?? []) {
		if (from === into) throw new Error("Cannot merge a thread into itself.");
		find(into);
		next.threads.splice(next.threads.indexOf(find(from)), 1);
		if (next.focus === from) next.focus = into;
	}
	for (const number of changes.remove ?? []) {
		next.threads.splice(next.threads.indexOf(find(number)), 1);
		if (next.focus === number) delete next.focus;
	}
	if (changes.focus === null) delete next.focus;
	else if (changes.focus !== undefined) next.focus = find(changes.focus).id;
	if (changes.reflection !== undefined) next.reflection = changes.reflection.trim();
	if (changes.recommendation !== undefined) next.recommendation = changes.recommendation.trim();
	return readThreads(next);
}
