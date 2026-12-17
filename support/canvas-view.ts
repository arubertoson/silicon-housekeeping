/** Standalone Rex terminal, launched with Node's native TypeScript support. */
import { watchFocus } from "./canvas-focus.ts";
import { existsSync, watch } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { readCanvas, type Canvas } from "./canvas.ts";

const output = process.stdout;
let canvas: Canvas | undefined;

// Model-generated prose must never control the terminal.
function plain(text: string) {
	return text.replace(/[\x00-\x1f\x7f-\x9f\s]+/gu, " ").trim();
}

function draw() {
	if (!canvas) {
		output.write("\x1b[H\x1b[2J");
		return;
	}
	const width = Math.max(1, (output.columns || 60) - 2);
	const height = Math.max(1, output.rows || 24);
	const heading = (label: string) => `\x1b[1;36m${truncateToWidth(label, width)}\x1b[0m`;
	const lines = [heading("Threads")];
	const threads = [...canvas.threads].sort((a, b) => Number(b.id === canvas?.focus) - Number(a.id === canvas?.focus));
	const sections = [["Reflection", canvas.reflection], ["Recommendation", canvas.recommendation]];
	const notes = sections.filter(([, text]) => text).map(([label, text]) => {
		const wrapped = wrapTextWithAnsi(plain(text), width);
		const limit = Math.max(1, Math.floor((height - 6) / 4));
		if (wrapped.length > limit) wrapped[limit - 1] = truncateToWidth(`${wrapped[limit - 1]} …`, width);
		return ["", heading(label), ...wrapped.slice(0, limit)];
	});
	const available = Math.max(1, height - 1 - notes.flat().length);
	const count = threads.length > available ? Math.max(1, available - 1) : threads.length;
	for (const item of threads.slice(0, count)) {
		const focused = item.id === canvas.focus;
		const line = truncateToWidth(`${focused ? "▶" : " "} ${item.id}  ${plain(item.title)}`, width);
		lines.push(focused ? `\x1b[1m${line}\x1b[0m` : line);
	}
	if (threads.length > count) lines.push(truncateToWidth(`  +${threads.length - count} more`, width));
	if (!threads.length) lines.push(truncateToWidth("  No threads yet", width));
	lines.push(...notes.flat());
	output.write(`\x1b[H\x1b[2J${lines.slice(0, height).map(line => ` ${line}`).join("\r\n")}`);
}

const directory = process.argv[2];
let focused: string | undefined;
let socket: Socket | undefined;

function follow(block?: string) {
	socket?.destroy();
	socket = undefined;
	focused = block;
	canvas = undefined;
	draw();
	if (!block || !/^block:[\w-]+$/.test(block)) return;
	const path = join(directory, block);
	if (!existsSync(path)) return;
	const connection = createConnection(path);
	socket = connection;
	const input = createInterface({ input: connection });
	input.on("error", () => connection.destroy());
	input.on("line", line => {
		if (socket !== connection) return;
		canvas = readCanvas(JSON.parse(line));
		draw();
	});
	connection.on("close", () => {
		if (socket !== connection) return;
		socket = undefined;
		canvas = undefined;
		draw();
	});
}


output.write("\x1b[?25l");
process.on("exit", () => output.write("\x1b[?25h"));
output.on("resize", draw);
watch(directory, (_event, file) => {
	if (file === focused) follow(focused);
});
const stop = watchFocus(block => {
	if (block !== process.env.REX_BLOCK && block !== focused) follow(block);
}, () => process.exit(1));
process.on("exit", stop);
