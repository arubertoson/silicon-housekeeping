import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

function settings() {
	const file = join(getAgentDir(), "split.json");
	const config: unknown = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
	if (!isRecord(config)) throw new Error(`Expected an object in ${file}.`);
	const { sidebarWidth = 40, maxSidebarPanes = 3 } = config;
	if (typeof sidebarWidth !== "number" || !Number.isInteger(sidebarWidth) || sidebarWidth < 1 || sidebarWidth > 99 ||
		typeof maxSidebarPanes !== "number" || !Number.isSafeInteger(maxSidebarPanes) || maxSidebarPanes < 1) {
		throw new Error(`Invalid ${file}: sidebarWidth must be an integer percentage (1–99) and maxSidebarPanes a positive integer.`);
	}
	return { sidebarWidth, maxSidebarPanes };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

type Node = { id: string } | {
	id: string;
	direction: "horizontal" | "vertical";
	ratio: number;
	before: Node;
	after: Node;
};

function parseLayout(value: unknown, blocks: Set<string>): Node {
	if (!isRecord(value)) throw new Error("Missing Rex layout.");
	const { block_id: id, split } = value;
	if (typeof id === "string" && /^block:[\w-]+$/.test(id) && !split && !blocks.has(id)) {
		blocks.add(id);
		return { id };
	}
	if (!id && isRecord(split) && typeof split.split_id === "string" && /^split:[\w-]+$/.test(split.split_id) &&
		(split.direction === "vertical" || split.direction === "horizontal") &&
		typeof split.ratio === "number" && split.ratio > 0 && split.ratio < 1) {
		return {
			id: split.split_id, direction: split.direction, ratio: split.ratio,
			before: parseLayout(split.before, blocks), after: parseLayout(split.after, blocks),
		};
	}
	throw new Error("Invalid Rex layout.");
}

interface Resize {
	before_block_id: string;
	after_block_id: string;
	ratio: number;
}

const incompatible = "This tab isn't a full-height primary with a right sidebar. Close extra panes or use /tab.";

// Closing a pane can leave unequal heights. Correct only the affected sidebar
// borders on the next launch, never the primary's width or another layer.
function stack(node: Node, resizes: Resize[]): string[] {
	if (!("direction" in node)) return [node.id];
	if (node.direction !== "vertical") throw new Error(incompatible);
	const top = stack(node.before, resizes);
	const bottom = stack(node.after, resizes);
	const ratio = top.length / (top.length + bottom.length);
	if (Math.abs(node.ratio - ratio) > 0.0001) {
		resizes.push({ before_block_id: top[top.length - 1], after_block_id: bottom[0], ratio });
	}
	return [...top, ...bottom];
}

/** Validate the implicit window lookup against REX_BLOCK before trusting its session or layout. */
function inspectLayout(window: Record<string, unknown>, pane: string) {
	const { session_id: session, layers } = window;
	if (typeof session !== "string" || !/^session:[\w-]+$/.test(session) || !Array.isArray(layers)) {
		throw new Error("Cannot verify the invoking Rex window.");
	}
	// A visited background workspace has its own layout above the tiled panes.
	for (const layer of layers) {
		if (!isRecord(layer) || !layer.layout || layer.state === "minimized") continue;
		const blocks = new Set<string>();
		const root = parseLayout(layer.layout, blocks);
		if (blocks.has(pane)) return { session, root };
	}
	throw new Error("Cannot find the invoking Rex block in a visible layout.");
}

export function planLaunch(window: Record<string, unknown>, pane: string, tab: boolean) {
	const { session, root } = inspectLayout(window, pane);
	if (tab) return { session };

	const { sidebarWidth, maxSidebarPanes } = settings();
	const resizes: Resize[] = [];
	if (!("direction" in root)) {
		return { session, split: { anchor_id: pane, direction: "horizontal", ratio: (100 - sidebarWidth) / 100 }, resizes };
	}
	if (root.direction !== "horizontal" || "direction" in root.before) throw new Error(incompatible);
	const count = stack(root.after, resizes).length;
	if (count >= maxSidebarPanes) throw new Error(`Sidebar full (${count}/${maxSidebarPanes}). Close a pane or use /tab.`);
	// Anchor the entire right subtree, not the last block. Its N existing rows
	// receive N/(N+1) of the height, leaving one equal row for the new child.
	return { session, split: { anchor_id: root.after.id, direction: "vertical", ratio: count / (count + 1) }, resizes };
}
