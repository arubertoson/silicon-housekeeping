---
name: odin
description: Use when writing, reviewing, or refactoring Odin code. Apply Karl2D-inspired conventions for layout, explanatory comments, data, procedures, and allocation.
---

# Odin

Load `application-design` and `testing-styleguide` before changing code.
Follow explicit project rules. For a style review, compare existing code to
these examples rather than assuming repeated patterns are intentional. Keep
changes within the requested files.

The reference is [Karl2D at 2d3e1cd](https://github.com/karl-zylinski/karl2d/tree/2d3e1cd).
For calibration, read `load_font` in `opentype/font.odin`, `init` in
`karl2d.odin`, and `tests/image/image_test.odin`. The examples below are
original. Borrow the writing style, not the engine architecture.

## Lay out the steps

Use tabs. Give each guard, loop and branch a block with its body on separate
lines, even for a single return. Use blank lines to group related statements
and separate logical steps. Favor breathing room around control flow, but
don't mechanically separate every statement. A call, its immediate error
check and deferred cleanup often read best as one group.

Avoid compressing the procedure into a sequence of checks:

```odin
page, err := open_page(path)
if err != .None {return {}, err}
defer close_page(page)
if index < 0 || index >= len(page.tiles) {return {}, .Out_Of_Range}
return page.tiles[index], .None
```

Instead, make the success path easy to follow:

```odin
// Tiles store their pixels by value, so the result survives closing the page.
load_tile :: proc(path: string, index: int) -> (Tile, Load_Error) {
	page, err := open_page(path)
	if err != .None {
		return {}, err
	}
	defer close_page(page)

	if index < 0 || index >= len(page.tiles) {
		return {}, .Out_Of_Range
	}

	return page.tiles[index], .None
}
```

Keep short signatures and calls on one line. When they get hard to scan,
break at parameter or argument boundaries. Keep a short result list together.
Break long conditions between complete comparisons, not between an operator
and its operand. Give a meaningful condition a name when that clarifies it.

## Explain the idea

Write for someone reading this code for the first time. A comment can save
them from having to reconstruct the model, even when the code is correct
and the names are good.

- Introduce a file or procedure when its role, intended use or relationship
  to nearby code isn't obvious. Include a small call example if it helps.
- Explain what a field represents: units, coordinate space, valid range,
  what an absent value means, or how it relates to another field.
- Before a non-obvious block, explain the approach and why it works. Use a
  few sentences when the reader needs the reasoning.
- Say who owns returned data and what invalidates it. Mention failure effects
  when the caller needs to recover or retry.

Keep the explanation beside the code it describes. Skip narration, decorative
headings on small files and boilerplate comments on every declaration.

## Give data room

Use `Tile_Kind` for types, `.Deep_Water` for variants, `TILE_SIZE` for constants,
and `tile_at` or `tile_pos` for procedures and values. Keep `x`, `dt` and `pos`
short when their meaning is local.

Give distinct fields their own lines, even when their types match. Separate
conceptual groups with a blank line. Use named fields when swapping values
would be easy to miss. Positional values are fine for familiar small tuples.

```odin
Tile_Page :: struct {
	width: int,
	height: int,

	// Rows share the atlas storage. The next row starts `stride` tiles
	// later, which can be more than the visible width of this page.
	stride: int,
	tiles: []Tile,
}
```

Use `:=` for computed values and `name: Type` when the zero value is the
starting point. Iterate by reference to update stored elements in place.
Use an enum-indexed array when each variant maps to a value. Keep switches
exhaustive unless unhandled variants deliberately do nothing; then use
`#partial switch`.

## Read the call site

Use defaults for common calls. Name exceptional arguments, particularly
booleans whose meaning would otherwise require opening the declaration.
Name results when their order is unclear, especially if they share a type.
Use `(value, ok)` when the caller only needs to know whether it worked.
Reserve `#optional_ok` for cases where using the result alone is meaningful.

Keep each failure near the operation that produced it. Use a specific error
name when several results are live. Don't discard an error or overwrite it
before checking it.

## Show the lifetime

Use `[N]T` for a known count, `[]T` for a view, and `[dynamic]T` when appending.
Use `context.temp_allocator` only when the reset point is known and the data
won't outlive it. Pair owned allocations with release. Clearing a struct with
`cache^ = {}` does not free its allocations.

## Review the formatted result

Run the project's formatter and read the diff, including tests. Check that:

- Guards have real blocks and blank lines still separate the steps.
- Conditions, calls and declarations aren't split in the middle of an idea.
- A reader can tell what the operation does, why the tricky part works and
  how long its results live.
- Tests separate setup, action and observations without labeling each step.
- A layout pass hasn't changed validation, error precedence or cleanup order.

If the formatter fights the layout, try restructuring the source first.
Test configuration changes on a copy before proposing repository-wide churn.
