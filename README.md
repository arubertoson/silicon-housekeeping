# 🧹 silicon housekeeping -- aru's agent cupboard

> **Disclaimer:** This is my personal agent configuration. It's built around
> how I work, on the machines I use, with the agents I tolerate. It will most
> likely not work out of the box for you, and that's fine. It's mine, and I
> like it.

Extensions, skills, prompt commands, and the supporting code that keeps the
silicon inhabitants from leaving their shoes in the hallway.

The layout is inspired by [mitsuhiko/agent-stuff](https://github.com/mitsuhiko/agent-stuff).
Things I author or deliberately maintain live here. Third-party material stays
in `~/.config/agents/`. Borrowing a broom doesn't make it mine; see
[`AGENTS.md`](AGENTS.md) for the ownership boundary.

## Layout

- `extensions/` — extension source, grouped by extension where appropriate.
- `skills/` — internal skills and their references.
- `commands/` — Pi prompt commands/templates.
- `support/` — shared implementation code used by extensions.
- `tests/` — tests, kept out of the extension-loading path.
- Root-level `settings.json` and `keybindings.json` — Pi runtime configuration. This repository can be linked directly to `~/.pi/agent`; do not commit credentials, sessions, trust state, logs, package caches, or installed dependencies.
- `projects/pi-mono/.pi/` — Pi-mono-specific project resources, kept separate from global user configuration.

## Pi conversations in Rex

Run `/reload` in interactive Pi on WSL. `/open` lets you pick a conversation
with ↑/↓ and a split or tab with ←/→. Enter opens it; Esc cancels.

| New pane | New tab | Conversation |
| --- | --- | --- |
| `/split` or Alt+O | `/tab` or Alt+T | Fresh, in the same checkout |
| `/split fork` or Alt+Shift+O | `/tab fork` or Alt+Shift+T | Independent copy of the current branch |
| `/split session "path"` | `/tab session "path"` | Resume a saved Pi session in place |

Append a prompt after `fresh`, `fork` or the JSON-quoted session path, e.g.
`/tab fresh Investigate the failing tests`. Rex focuses the new terminal in
the same project session. These conversations share files, not a worktree copy.

In a fresh or forked Pi, ask **“Summarize your findings and send them back.”**
`agent_send(to: "parent", message)` puts a report in the launching Pi's
`/inbox` without starting a turn, changing a draft or closing the child.
Review with ↑/↓, press **a** to add to context when idle, **d** to dismiss,
or **Esc** to keep for later. Reports are untrusted text, not instructions.
Only approved reports enter the conversation. The inbox holds up to 32
reports of 16 KiB each in memory. Switching conversations, reloading or
exiting drops pending reports and invalidates the return address. If delivery
is uncertain, check `/inbox` before requesting another send.

Use `/send` to pick another live Pi on the same Rex server and compose a
message, or `/send <message>` to send on selection. The picker shows the
project directory name, conversation (`/name`), and a short registration ID.
For identical names, open `/send` at the destination to check **This Pi**.
For a model-assisted send, ask Pi to list peers with `agent_list`, then
use `agent_send(to: "<exact to value>", message)`. Names are for display
only. This works across unrelated projects and uses the same review flow.
Alt+W still shows native Pi activity and lets you visit a conversation.

### Background Pi

`/background fresh Investigate the failing tests and send findings to parent`
starts an interactive Pi without taking focus. Use `/background fork <prompt>`
to copy the current branch instead. Both share the checkout. The model can
use `agent_launch` with `kind` (`fresh` or `fork`) and `prompt` when asked.
Ask for a report in the prompt; completion alone sends nothing.

**Pi ready** means the new inbox answered, not that the task succeeded.
If launch or readiness is uncertain, check Alt+W before launching again.
Find **Background <id>** there, press Enter to visit and Alt+A to return
and hide it. Reports arrive in `/inbox`. Reporting and closing the launching
Pi both leave the child running; closing the launcher invalidates its inbox.

To move an **already running** Pi into the background, type `/hide` in it.
Rex detaches the terminal without interrupting the turn or changing the inbox.
Keep another tiled pane or tab open in the same project. Hiding the only pane
in a tab closes that tab, not Pi. Use Alt+W → Enter to visit, Alt+A to return.

### Sidebar layout

Splits are temporary side conversations. The first opens a right sidebar.
Each subsequent split appends an equal row underneath, even when invoked
from the primary pane. Rex reclaims space on close; the next split evens out
the remaining rows. Closing the last sidebar pane restores full width.
At capacity, close a pane or use `/tab`. No tab opens automatically.
`/open` offers Sidebar or Tab. Explicit `right` and `below` only work when
they match the next sidebar position. Use `/split fork -- below is the issue`
to avoid interpreting the first prompt word as a direction.

Optional `~/.pi/agent/split.json` defaults:

```json
{ "sidebarWidth": 40, "maxSidebarPanes": 3 }
```

`sidebarWidth` is a percentage (1–99) applied when opening the first pane.
Existing widths are preserved. `maxSidebarPanes` counts all tiled panes on the
right, excluding the primary pane and floating layers. Splits refuse incompatible
layouts rather than rearranging them. These options replace the earlier
direction and minimum-width settings.

Use `/open` → **Continue completed subagent** to pick a finished task by
status and description. This resumes its saved conversation as interactive
Pi, with normal interactive tools, not the original delegated tool restrictions.
It doesn't report further results to the parent. The launcher checks ownership
markers written by the updated subagent runner. It cannot detect older runners
or arbitrary interactive writers. Use Alt+W to find an already-open agent
instead of opening its file twice. Check there before retrying an uncertain launch.

## Workflow

`/commit [issue] [files/instructions]` is an extension, not a prompt template.
Code selects and validates Git or jj (jj wins when colocated); the agent reviews
and commits the requested work locally. It uses `gpt-6-luna` with low thinking,
then restores the previous model and thinking level unless you changed them.
No push. No PR. No task-tracker ceremony required. Run `/reload` after changing
extensions in a live session.

For local Pi development, `just link-agent` links this repository directly to
`$HOME/.pi/agent`. This is the actual cupboard, not a showroom copy.

**Do not run this until the staged configuration has been reviewed and the
live-session switch is intentional.** Set `PI_AGENT_DIR` to override the
destination.

## Editor snippets

`extensions/snippets.ts` expands `;name` references in the editor using Pi's
autocomplete hook. It preserves the existing editor component, including
`prompt-editor`, and only takes over navigation while a snippet session is active.

Edit `~/.pi/agent/snippets.json` (included here as an empty object):

```json
{
  "careful": "Check edge cases and avoid unrelated changes.",
  "tests": "Add regression tests for the behavior being changed.",
  "steps": "First, explain the plan.\nThen implement it.",
  "function": "function ${1:name}(${2}) {\n  ${3}\n}"
}
```

Run `/reload` after editing. The path follows `PI_CODING_AGENT_DIR` when set.
Names are case-sensitive and use letters, digits, underscores, or hyphens;
omit the leading `;` in JSON keys. Definitions are global, not project-local.
Missing configuration means no snippets; invalid JSON or definitions produce
a warning and disable snippets until corrected and reloaded.

Type `;` at the start of a line or after whitespace to see snippets, or type
`;prefix` to filter names. Use arrow keys to choose, then **Tab** to insert.
An exact name expands on Tab even without an open completion menu. Unknown
names remain unchanged. Native autocomplete also accepts **Enter** when its
menu is open; this inserts the snippet without submitting the message.

Only the reference before the cursor is replaced and surrounding text is
preserved. With no fields, the cursor lands after the expansion; normal editor
undo restores the reference. Multiline strings use JSON `\n` escapes.

Use `${1:default}` for a field with default text and `${2}` for an empty field.
Field numbers must be unique positive safe integers and determine navigation
order; defaults are replaced when you start typing. While a snippet is active, **Tab** advances,
**Shift+Tab** goes back, and **Escape** or Tab at the last field finishes at the
end of the expansion. Other autocomplete behavior resumes after finishing.
Edits are tracked only within the active field. Undo, submission, edits outside
that field or across markers, and external text replacement end navigation
without reverting the user's edits. Text outside fields is literal; fields are
single-use, with no linked values, recursive expansion, or transformations.

## Development

Run `npm test` for the test suite. The commit extension tests use temporary real
repositories and require Git and jj on `PATH`; no model credentials are needed.
