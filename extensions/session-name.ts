import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { generateName, NAME_HINT, nameSession, ownership, snapshot } from "../support/session-name.ts";

/** A name without a matching ownership record belongs to the user. */
export default function sessionName(pi: ExtensionAPI) {
	let active: ExtensionContext | undefined;
	let generation: AbortController | undefined;
	let userTurn = false;

	function cancel() {
		generation?.abort();
		generation = undefined;
	}

	// Never hold the conversation open for housekeeping. A manual rename, claim,
	// branch change or session switch while the request runs must win.
	async function assess(ctx: ExtensionContext) {
		const input = snapshot(ctx);
		if (!input.fallback) return;
		if (!pi.getSessionName()) nameSession(pi, ctx, input.fallback, "provisional");
		const owner = ownership(ctx);
		if (owner.kind !== "provisional" && owner.kind !== "automatic") return;
		const previous = owner.kind === "automatic" ? pi.getSessionName() : undefined;
		const session = ctx.sessionManager.getSessionId();
		const controller = new AbortController();
		generation = controller;
		const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
		let name: string | undefined;
		try {
			name = await generateName(ctx, previous, input, signal);
		} catch {
			// Provider unavailable: keep the local fallback until the next assessment.
		} finally {
			if (generation === controller) generation = undefined;
		}
		if (controller.signal.aborted || session !== ctx.sessionManager.getSessionId() || ownership(ctx).id !== owner.id) return;
		nameSession(pi, ctx, name || pi.getSessionName() || input.fallback, "automatic");
	}

	function check(ctx: ExtensionContext, userExchange: boolean) {
		if (ctx.mode !== "tui" || generation) return;
		const owner = ownership(ctx);
		if (owner.kind === "missing" || (userExchange && (owner.kind === "provisional" ||
			(owner.kind === "automatic" && owner.elapsed >= 10)))) {
			void assess(ctx).catch(() => ctx.ui.notify("Could not refresh session name.", "warning"));
		}
	}

	pi.on("session_start", (event, ctx) => {
		active = ctx;
		// Split children start in a different process. Consume launch-only hints
		// before they can leak to shells, reloads or nested sessions.
		const title = process.env.PI_SESSION_TITLE;
		const fork = event.reason === "fork" || (event.reason === "startup" && process.env.PI_SESSION_FORK === "1");
		delete process.env.PI_SESSION_TITLE;
		delete process.env.PI_SESSION_FORK;
		if (event.reason === "startup" && title) nameSession(pi, ctx, title, "workflow", fork);
		else if (fork) {
			const parent = pi.getSessionName() || snapshot(ctx).fallback || "Discussion";
			nameSession(pi, ctx, `Fork · ${parent}`, "provisional", true);
		}
		check(ctx, false);
	});
	pi.on("session_tree", (_event, ctx) => {
		cancel();
		check(ctx, false);
	});
	pi.on("session_shutdown", () => {
		cancel();
		active = undefined;
		userTurn = false;
	});
	pi.on("before_agent_start", (event, ctx) => {
		if (ctx.mode !== "tui" || event.messageType !== "user") return;
		userTurn = true;
		if (!pi.getSessionName()) nameSession(pi, ctx, event.prompt, "provisional");
	});
	pi.on("agent_settled", (event, ctx) => {
		const completed = userTurn && !event.aborted;
		userTurn = false;
		check(ctx, completed);
	});
	pi.events.on(NAME_HINT, name => {
		if (active && typeof name === "string") {
			cancel();
			nameSession(pi, active, name, "workflow");
		}
	});
}
