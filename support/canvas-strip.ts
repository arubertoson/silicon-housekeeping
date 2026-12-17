import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Canvas } from "./canvas.ts";
import { watchFocus } from "./canvas-focus.ts";

function plain(text: string) {
	return text.replace(/[\x00-\x1f\x7f-\x9f\s]+/gu, " ").trim();
}

/** A focus-local glance, never a second transcript. */
export function canvasStrip(ctx: ExtensionContext, block: string, initial: Canvas) {
	const ui = ctx.ui;
	let canvas = initial;
	let visible = false;
	let captured = "";
	function paint() {
		if (!visible) return;
		ui.setWidget("discussion-canvas", (_tui, theme) => ({
			invalidate() {},
			render(width) {
				const thread = canvas.threads.find(item => item.id === canvas.focus);
				const title = thread ? `▶ ${thread.id}  ${plain(thread.title)}` : `Canvas · ${canvas.threads.length} threads`;
				const hint = "  Alt+C";
				const first = truncateToWidth(title, Math.max(1, width - hint.length));
				const detail = captured || canvas.reflection || canvas.recommendation;
				return [theme.fg("accent", first) + (width > hint.length ? theme.fg("dim", hint) : ""),
					theme.fg("muted", truncateToWidth(plain(detail), width))];
			},
		}));
	}
	const stop = watchFocus(focus => {
		if (visible === (focus === block)) return;
		visible = focus === block;
		if (visible) paint();
		else ui.setWidget("discussion-canvas", undefined);
	}, () => {
		if (visible) ui.setWidget("discussion-canvas", undefined);
		visible = false;
	});
	return {
		update(next: Canvas) {
			const additions = next.threads.filter(item => item.id >= canvas.nextId && item.id !== next.focus);
			captured = additions.map(item => `+ ${item.id} ${item.title}`).join("   ");
			canvas = next;
			paint();
		},
		close() {
			stop();
			if (visible) ui.setWidget("discussion-canvas", undefined);
		},
	};
}

/** Inspect the full discussion without resizing any pane or adding a chat turn. */
export async function inspectCanvas(ctx: ExtensionContext, canvas: Canvas) {
	await ctx.ui.custom<void>((tui, theme, _keys, done) => {
		let offset = 0;
		return {
			invalidate() {},
			handleInput(data) {
				if (matchesKey(data, "up")) offset--;
				else if (matchesKey(data, "down")) offset++;
				else if ((["escape", "alt+c", "enter", "q"] as const).some(key => matchesKey(data, key))) return done();
				tui.requestRender();
			},
			render(width) {
				const inner = Math.max(1, width - 4);
				const rows = Math.max(1, tui.terminal.rows - 6);
				const lines = canvas.threads.flatMap(item => {
					const focus = item.id === canvas.focus;
					return wrapTextWithAnsi(`${focus ? "▶" : " "} ${item.id}  ${plain(item.title)}`, inner)
						.map(line => theme.fg(focus ? "accent" : "text", line));
				});
				for (const [label, text] of [["Reflection", canvas.reflection], ["Recommendation", canvas.recommendation]]) {
					if (text) lines.push("", theme.fg("accent", label), ...wrapTextWithAnsi(plain(text), inner));
				}
				offset = Math.max(0, Math.min(offset, lines.length - rows));
				return [theme.fg("accent", "Threads"), ...lines.slice(offset, offset + rows), theme.fg("dim", "↑↓ scroll · Esc close")]
					.map(line => truncateToWidth(`  ${line}`, width));
			},
		};
	}, { overlay: true, overlayOptions: { width: "90%", maxHeight: "100%" } });
}
