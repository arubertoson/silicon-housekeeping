import { keyText, type Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";
import type { Threads } from "./threads.ts";

/** A snapshot of this merge, independent of subsequent thread edits. */
export interface MergeReport {
	name: string;
	threads: Threads["threads"];
	changes: Array<{
		id: number;
		title: string;
		consolidated: boolean;
		separate?: string;
		conflict?: string;
	}>;
}

function plain(text: string) {
	return text.replace(/[\x00-\x1f\x7f-\x9f\s]+/gu, " ").trim();
}

/** Conflicts remain visible even when Pi collapses tool output. */
export function mergeView(report: MergeReport, expanded: boolean, theme: Theme): Component {
	const { changes, threads } = report;
	const added = changes.filter(change => !change.consolidated && !change.separate);
	const consolidated = changes.filter(change => change.consolidated);
	const separate = changes.filter(change => change.separate);
	const conflicts = changes.filter(change => change.conflict);
	const counts = [theme.fg("success", `${added.length + separate.length} added`)];
	if (separate.length) counts.push(theme.fg("warning", `(${separate.length} kept separate)`));
	counts.push(theme.fg("accent", `· ${consolidated.length} consolidated`));
	if (conflicts.length) counts.push(theme.fg("error", `· ${conflicts.length} ${conflicts.length === 1 ? "conflict" : "conflicts"}`));

	return {
		invalidate() {},
		render(width) {
			if (width < 1) return [];
			const lines: string[] = [];
			function write(text: string, indent = 0) {
				const padding = width - indent >= 12 ? " ".repeat(indent) : "";
				for (const line of wrapTextWithAnsi(text, width - padding.length)) {
					lines.push(padding + truncateToWidth(line, width - padding.length));
				}
			}
			function row(id: number, title: string, detail?: string) {
				const prefix = theme.fg("accent", `#${id}`) + "  ";
				write(prefix + theme.bold(plain(title)));
				if (detail) write(theme.fg("muted", plain(detail)), visibleWidth(prefix));
			}
			function section(label: string, color: Parameters<Theme["fg"]>[0], items: typeof changes, reason?: "conflict" | "separate") {
				if (!items.length) return;
				lines.push("");
				write(theme.bold(theme.fg(color, `${label} · ${items.length}`)));
				const visible = expanded || reason === "conflict" ? items : items.slice(0, 2);
				for (const item of visible) {
					const arrow = item.consolidated && !reason ? "← " : "";
					row(item.id, arrow + item.title, reason && item[reason]);
				}
				if (visible.length < items.length) write(theme.fg("muted", `… ${items.length - visible.length} more`));
			}

			write(theme.fg("success", "✓ Merged ") + theme.bold(plain(report.name)));
			write(counts.join(" "));
			section("Conflicts", "error", conflicts, "conflict");
			section("Kept separate", "warning", separate, "separate");
			section("Consolidated", "accent", consolidated);
			if (expanded) {
				section(separate.length ? "Other additions" : "Added", "success", added);
				lines.push("");
				write(theme.bold(theme.fg("accent", `Threads · ${threads.length}`)));
				for (const thread of threads) row(thread.id, thread.title, thread.summary);
			} else {
				const key = keyText("app.tools.expand");
				lines.push("");
				write(theme.fg("muted", `${key ? `${key} · ` : ""}Full report and thread list (${threads.length})`));
			}
			return lines;
		},
	};
}
