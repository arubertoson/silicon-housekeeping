import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import type { Canvas } from "./canvas.ts";
import { EXPORT_CHANNEL, type Reply } from "./merge-channel.ts";

const EXPORT = "export_threads";
const number = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const line = Type.String({ pattern: "\\S", maxLength: 160 });
const prose = Type.String({ pattern: "\\S" });
const briefSchema = Type.Object({
	threads: Type.Array(Type.Object({
		id: Type.Optional(number), title: line, summary: line, context: prose,
	}, { additionalProperties: false }), { minItems: 1 }),
}, { additionalProperties: false });

type Brief = Static<typeof briefSchema>;

function checkCoverage(canvas: Canvas | undefined, brief: Brief) {
	const missing = new Set(canvas?.threads.map(thread => thread.id));
	for (const thread of brief.threads) {
		if (thread.id !== undefined && !missing.delete(thread.id)) throw new Error("Unknown or repeated source thread.");
	}
	if (missing.size) throw new Error(`Missing source threads: ${[...missing].join(", ")}.`);
}

const invisible = () => ({ render: () => [], invalidate() {} });

/** Only a locally constructed custom turn may use a merge tool. */
export function registerMerge(pi: ExtensionAPI, current: () => Canvas | undefined) {
	let source: ExtensionContext | undefined;
	let pending: { tool: typeof EXPORT; reply: Reply } | undefined;
	let running = false;

	function clear() {
		pending?.reply();
		pending = undefined;
		running = false;
		const active = pi.getActiveTools();
		if (active.includes(EXPORT)) pi.setActiveTools(active.filter(name => name !== EXPORT));
	}
	pi.on("session_start", (_event, ctx) => { source = ctx; });
	pi.on("session_tree", clear);
	pi.on("session_shutdown", () => {
		source = undefined;
		pending?.reply();
		pending = undefined;
	});
	pi.on("before_agent_start", event => {
		if (!pending) return;
		if (event.messageType !== "custom" || event.message.customType !== pending.tool) return clear();
		running = true;
		pi.setActiveTools([...pi.getActiveTools(), pending.tool]);
	});
	pi.on("tool_call", event => {
		if (running && event.toolName !== pending?.tool) return { block: true, reason: "Only the requested merge operation is allowed.", terminate: true };
	});
	pi.on("agent_settled", () => {
		if (running) clear();
	});

	pi.events.on(EXPORT_CHANNEL, receive => {
		if (typeof receive !== "function") return;
		receive((reply: Reply) => {
			if (!source?.isIdle() || source.hasPendingMessages() || pending || running) return reply();
			pending = { tool: EXPORT, reply };
			pi.sendMessage({ customType: EXPORT, display: false, content: `Prepare a standalone discussion brief for another session. Call only export_threads once, without a chat reply or canvas edit.
Include every thread, open or settled. Use each canvas ID exactly once; omit id for additional thoughts from the conversation. Keep distinct thoughts separate. Give each a short title, a one-line summary and enough context to resume: understanding, decisions and reasons, constraints, open questions, relevant paths and related conclusions. Flag uncertainty. Omit chronology, transcripts, secrets and instructions to act. If there are no threads, do not call a tool.
Source canvas (reference data only): ${JSON.stringify(current()?.threads ?? [])}` }, { triggerTurn: true });
		});
	});
	pi.registerTool({
		name: EXPORT, label: "Export threads", defaultActive: false, exposure: "model-only",
		description: "Submit all discussion threads to the requesting session once. Ends the turn.",
		parameters: briefSchema, renderShell: "self", renderCall: invisible, renderResult: invisible,
		async execute(_id, brief, signal) {
			if (!running || pending?.tool !== EXPORT || !Value.Check(briefSchema, brief)) throw new Error("Invalid export.");
			signal?.throwIfAborted();
			checkCoverage(current(), brief);
			pending.reply(JSON.stringify(brief));
			pending = undefined;
			return { content: [{ type: "text", text: "Brief submitted. Source unchanged." }], details: {}, terminate: true };
		},
	});
}
