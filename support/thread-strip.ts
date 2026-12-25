import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Threads } from "./threads.ts";

function plain(text: string) {
	return text.replace(/[\x00-\x1f\x7f-\x9f\s]+/gu, " ").trim();
}

function threadHeader(title: string, width: number, theme: Theme) {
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

function expandedLines(state: Threads, width: number, theme: Theme) {
	const lines = [threadHeader("Threads", width, theme)];
	for (const item of state.threads) {
		const focus = item.id === state.focus;
		const prefix = `${focus ? "▶" : " "} ${item.id}  `;
		const title = prefix + plain(item.title);
		for (const line of wrapTextWithAnsi(title, width)) lines.push(theme.fg(focus ? "accent" : "text", line));
		if (item.summary) lines.push(summaryLine(item.summary, prefix, width, theme));
	}
	return lines.map(line => truncateToWidth(line, width));
}

/** Both views are passive widgets so toggling never takes input from the editor. */
export function threadStrip(ctx: ExtensionContext, initial: Threads) {
	const ui = ctx.ui;
	let state = initial;
	let expanded = false;
	let captured = "";
	function paint() {
		ui.setWidget("discussion-threads", (_tui, theme) => ({
			invalidate() {},
			render(width) {
				if (expanded) return expandedLines(state, width, theme);
				const thread = state.threads.find(item => item.id === state.focus);
				const prefix = thread ? `▶ ${thread.id}  ` : "";
				const title = thread ? prefix + plain(thread.title) : `Threads · ${state.threads.length}`;
				const detail = captured || thread?.summary || state.reflection || state.recommendation;
				const align = !captured && thread?.summary ? `── ${prefix}` : "";
				return [threadHeader(title, width, theme), summaryLine(detail, align, width, theme)];
			},
		}));
	}
	paint();
	return {
		toggle() {
			expanded = !expanded;
			paint();
		},
		update(next: Threads) {
			const additions = next.threads.filter(item => item.id >= state.nextId && item.id !== next.focus);
			captured = additions.map(item => `+ ${item.id} ${item.title}`).join("   ");
			state = next;
			paint();
		},
		close() {
			ui.setWidget("discussion-threads", undefined);
		},
	};
}
