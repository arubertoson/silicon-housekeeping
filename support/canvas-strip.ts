import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Canvas } from "./canvas.ts";
import { watchFocus } from "./canvas-focus.ts";

function plain(text: string) {
	return text.replace(/[\x00-\x1f\x7f-\x9f\s]+/gu, " ").trim();
}

function canvasHeader(title: string, width: number, theme: Theme) {
	const prefix = "── ";
	const hint = " Alt+C ──";
	const room = width - prefix.length - hint.length - 2;
	if (room < "Threads".length) {
		return truncateToWidth(theme.fg("dim", prefix) + theme.fg("accent", title), width);
	}
	const label = truncateToWidth(title, room);
	const rule = "─".repeat(room - visibleWidth(label) + 1);
	return theme.fg("dim", prefix) + theme.fg("accent", label) + theme.fg("dim", ` ${rule}${hint}`);
}

function summaryLine(summary: string, prefix: string, width: number, theme: Theme) {
	const indent = visibleWidth(prefix);
	const padding = width - indent >= 12 ? " ".repeat(indent) : "";
	return theme.fg("muted", truncateToWidth(padding + plain(summary), width));
}

function expandedLines(canvas: Canvas, width: number, theme: Theme) {
	const lines = [canvasHeader("Threads", width, theme)];
	for (const item of canvas.threads) {
		const focus = item.id === canvas.focus;
		const prefix = `${focus ? "▶" : " "} ${item.id}  `;
		const title = prefix + plain(item.title);
		for (const line of wrapTextWithAnsi(title, width)) lines.push(theme.fg(focus ? "accent" : "text", line));
		if (item.summary) lines.push(summaryLine(item.summary, prefix, width, theme));
	}
	return lines.map(line => truncateToWidth(line, width));
}

/** Both views are passive widgets so toggling never takes input from the editor. */
export function canvasStrip(ctx: ExtensionContext, block: string | undefined, initial: Canvas) {
	const ui = ctx.ui;
	let canvas = initial;
	let visible = !block;
	let expanded = false;
	let captured = "";
	function paint() {
		if (!visible) return;
		// Outside Rex, restored canvases are only visible on demand.
		if (!block && !expanded) return ui.setWidget("discussion-canvas", undefined);
		ui.setWidget("discussion-canvas", (_tui, theme) => ({
			invalidate() {},
			render(width) {
				if (expanded) return expandedLines(canvas, width, theme);
				const thread = canvas.threads.find(item => item.id === canvas.focus);
				const prefix = thread ? `▶ ${thread.id}  ` : "";
				const title = thread ? prefix + plain(thread.title) : `Canvas · ${canvas.threads.length} threads`;
				const detail = captured || thread?.summary || canvas.reflection || canvas.recommendation;
				const align = !captured && thread?.summary ? `── ${prefix}` : "";
				return [canvasHeader(title, width, theme), summaryLine(detail, align, width, theme)];
			},
		}));
	}
	const stop = block && watchFocus(focus => {
		if (visible === (focus === block)) return;
		visible = focus === block;
		if (visible) paint();
		else ui.setWidget("discussion-canvas", undefined);
	}, () => {
		if (visible) ui.setWidget("discussion-canvas", undefined);
		visible = false;
	});
	return {
		toggle() {
			expanded = !expanded;
			paint();
		},
		update(next: Canvas) {
			const additions = next.threads.filter(item => item.id >= canvas.nextId && item.id !== next.focus);
			captured = additions.map(item => `+ ${item.id} ${item.title}`).join("   ");
			canvas = next;
			paint();
		},
		close() {
			if (stop) stop();
			if (visible) ui.setWidget("discussion-canvas", undefined);
		},
	};
}
