---
name: odin
description: Use when writing, reviewing, or refactoring Odin code. Apply Karl2D-inspired conventions for data, procedures, allocation, and layout.
---

# Odin

Before writing or modifying code, load `application-design` and
`testing-styleguide` unless already loaded.

Use these defaults where the project has no established convention.
Examples are original, informed by [Karl2D](https://github.com/karl-zylinski/karl2d/tree/2d3e1cd).

Use `Tile_Kind` for types, `.Deep_Water` for variants, `TILE_SIZE` for constants,
and `tile_at`, `tile_pos` for procedures and values. Use tabs. Separate steps
with blank lines. Give a reused condition a name like `hovering_drag_handle`;
keep `x`, `dt`, and `pos` short when their meaning is local.

## Let the data shape the code

Use an enum-indexed array when every variant has a value. Use `#partial switch`
when only a few variants need work and the rest deliberately do nothing.
Otherwise keep the compiler's exhaustiveness check.

```odin
Tile_Kind :: enum { Path, Mud, Ice, Deep_Water }

walk_speed := [Tile_Kind]f32 {
	.Path = 1,
	.Mud = 0.5,
	.Ice = 1,
	.Deep_Water = 0,
}
```

Use `:=` for a computed value and `name: Type` when the zero value is the
starting point. Iterate by reference to change the stored elements in place.

```odin
for &walker in walkers {
	speed := walk_speed[walker.tile]
	walker.pos += walker.dir * speed * dt

	#partial switch walker.tile {
	case .Mud: leave_tracks(walker.pos)
	case .Ice: walker.grip -= dt
	}
}
```

## Make the call easy to read

Use defaults for the common call and named arguments for exceptions. When
results share a type, name them in the signature and return them in that order.

```odin
split_rows :: proc(
	rows: []Row,
	at: int,
	gap: int = 0,
) -> (
	above: []Row,
	below: []Row,
) {
	above = rows[:at]
	below = rows[at + gap:]
	return above, below
}
```

Use `(value, ok)` when the caller only needs to know whether it worked.
Reserve `#optional_ok` for cases where using the result alone is meaningful.

## Show the lifetime

Use `[N]T` for a known count, `[]T` for a view, and `[dynamic]T` when appending.
For scratch data, `make([dynamic]Tile, context.temp_allocator)` fits only if
there's a known reset point and the data won't outlive it. For owned storage,
keep allocation and release paired. `cache^ = {}` clears the fields after
cleanup; it doesn't free their allocations.
