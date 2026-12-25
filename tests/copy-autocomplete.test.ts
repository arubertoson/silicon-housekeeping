import { CombinedAutocompleteProvider, type AutocompleteProvider } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import { copyAutocomplete } from "../support/copy-autocomplete.ts";

const options = { signal: new AbortController().signal };

function provider() {
	const base = new CombinedAutocompleteProvider([{ name: "copy", description: "Built-in copy" }, { name: "model" }], process.cwd());
	const current: AutocompleteProvider = {
		triggerCharacters: [";"],
		getSuggestions: vi.fn(base.getSuggestions.bind(base)),
		applyCompletion: vi.fn(base.applyCompletion.bind(base)),
		shouldTriggerFileCompletion: vi.fn(base.shouldTriggerFileCompletion.bind(base)),
	};
	return { current, wrapped: copyAutocomplete(current) };
}

describe("copy autocomplete", () => {
	it("offers all subcommands instead of files after a space", async () => {
		const { wrapped, current } = provider();
		const result = await wrapped.getSuggestions(["/copy "], 0, 6, { ...options, force: true });
		expect(result?.prefix).toBe("");
		expect(result?.items.map((item) => item.value)).toEqual(["message", "range", "block", "edit"]);
		expect(current.getSuggestions).not.toHaveBeenCalled();
		expect(wrapped.shouldTriggerFileCompletion?.(["/copy "], 0, 6)).toBe(false);
	});

	it("filters and completes the prefix without replacing the suffix", async () => {
		const { wrapped } = provider();
		const input = "/copy b suffix";
		const result = await wrapped.getSuggestions([input], 0, 7, options);
		expect(result?.items.map((item) => item.value)).toEqual(["block"]);
		if (!result) throw new Error("Missing suggestions");
		expect(wrapped.applyCompletion([input], 0, 7, result.items[0], result.prefix))
			.toEqual({ lines: ["/copy block suffix"], cursorLine: 0, cursorCol: 11 });
	});

	it("does not fall back to file suggestions for an unknown copy subcommand", async () => {
		const { wrapped, current } = provider();
		expect(await wrapped.getSuggestions(["/copy nope"], 0, 10, options)).toEqual({ prefix: "nope", items: [] });
		expect(current.getSuggestions).not.toHaveBeenCalled();
	});

	it.each(["/copy", "/model ", "/copy block extra"])("delegates unrelated input %j", async (input) => {
		const { wrapped, current } = provider();
		await wrapped.getSuggestions([input], 0, input.length, options);
		expect(current.getSuggestions).toHaveBeenCalledWith([input], 0, input.length, options);
		wrapped.shouldTriggerFileCompletion?.([input], 0, input.length);
		expect(current.shouldTriggerFileCompletion).toHaveBeenCalled();
		expect(wrapped.triggerCharacters).toEqual([";"]);
	});

	it("does not complete commands inside multiline input", async () => {
		const { wrapped, current } = provider();
		await wrapped.getSuggestions(["/copy b", "other input"], 0, 7, options);
		expect(current.getSuggestions).toHaveBeenCalled();
	});
});
