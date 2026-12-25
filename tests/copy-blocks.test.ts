import { describe, expect, it } from "vitest";
import { extractCopyBlocks } from "../support/copy-blocks.ts";

const markdown = (...lines: string[]) => lines.join("\n");

describe("copy fence extraction", () => {
	it.each([
		{ name: "info string", source: "```typescript title=example\ncode\n```", content: "code", language: "typescript" },
		{ name: "longer closing fence", source: "````\n```\ninside\n`````", content: "```\ninside", language: "" },
		{ name: "indented opening", source: "  ```python\n  if ready:\n    run()\n ```", content: "if ready:\n  run()", language: "python" },
		{ name: "unclosed fence", source: "```txt\na\nb\n", content: "a\nb\n", language: "txt" },
	])("extracts $name", ({ source, content, language }) => {
		expect(extractCopyBlocks(source)).toEqual([{ kind: "code", content, line: 1, language }]);
	});

	it("skips empty fences", () => {
		expect(extractCopyBlocks("```\n \n```")).toEqual([]);
	});
});

describe("copy blockquote extraction", () => {
	it.each([
		{ name: "lazy paragraph continuation", source: "> first\ncontinued\n> third", content: "first\ncontinued\nthird" },
		{ name: "nested quote", source: "> outer\n> > inner\n> end", content: "outer\n> inner\nend" },
	])("extracts $name", ({ source, content }) => {
		expect(extractCopyBlocks(source)).toEqual([{ kind: "quote", content, line: 1 }]);
	});

	it("preserves fenced code inside a quote without creating overlapping candidates", () => {
		const content = markdown("Quote:", "", "```sh", "> code data", "```", "", "After code.");
		const source = content.split("\n").map((line) => `> ${line}`).join("\n");
		expect(extractCopyBlocks(source)).toEqual([{ kind: "quote", content, line: 1 }]);
	});

	it("does not absorb an unquoted fence or heading as a lazy paragraph continuation", () => {
		expect(extractCopyBlocks(markdown("> quote", "```sh", "> code data", "```", "# heading", "outside"))).toEqual([
			{ kind: "quote", content: "quote", line: 1 },
			{ kind: "code", content: "> code data", line: 2, language: "sh" },
		]);
	});

	it("returns separate blocks in source order with original line numbers", () => {
		expect(extractCopyBlocks(markdown("", "Intro", "~~~js", "run()", "~~~", "", "> first", ">", "> second", "", "> third"))).toEqual([
			{ kind: "code", content: "run()", line: 3, language: "js" },
			{ kind: "quote", content: "first\n\nsecond", line: 7 },
			{ kind: "quote", content: "third", line: 11 },
		]);
	});
});
