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
- `prompts/` — Pi prompt templates.
- `support/` — shared implementation code used by extensions.
- `tests/` — tests, kept out of the extension-loading path.
- `config/` — global agent instructions and initial model modes. The root `AGENTS.md` applies only to this repository.
- `settings.json`, `keybindings.json`, `snippets.json` — linked configuration. Pi can write settings back here; review the diff after updates.

## Installation

Use a permanent checkout and a real `~/.pi/agent` directory, **not** a link to
this repository. Use Node.js, npm, Pi (tested with 1.10.0), Bash, GNU coreutils
and `just`. Run `npm ci` for local development and tests.

1. Review `settings.json`. External paths are machine-specific: the four
   agent-stuff extensions, Parley, pi-cached-compaction and pi-claude-code
   need their own checkouts. Make `npm:@ff-labs/pi-fff` available in Pi's
   package directory. The installer does not fetch packages or credentials.
2. Run `just plan` to preview links and check for conflicts. Resolve any
   blockers manually, then run `just install`. To stage elsewhere, set
   `PI_CODING_AGENT_DIR` for both commands (`PI_AGENT_DIR` is a legacy
   installer fallback only).
3. Check `pi list` and start Pi. The linked `extensions/` directory is
   discovered automatically. Restart or `/reload` after extension changes.

`modes.json` is seeded from `config/modes.json` only if absent. Use `/mode`
or Ctrl+P to select or cycle modes. New interactive conversations use the
last mode unless started with `--model` or `--thinking`. Scripted runs keep
Pi's own selection. Sessions, auth, trust, MCP configuration and package
caches stay local to the agent directory, outside this checkout.

Rex is required only for Rex pane and messaging features. The dotfiles
tmux fallback uses `dev-workspace`; its old agent overview expects a status
publisher that this configuration no longer provides. Ordinary Pi, shell
questions and in-process subagents do not require Rex.

## Session names

Interactive Pi uses the first prompt as a provisional title. After the first
exchange, then every ten further user turns, it asks for a short title using
bounded excerpts from the opening, recent discussion and current threads.
It prefers the lowest estimated cost among scoped models on the same
provider (available models if unscoped). This is a separate, potentially
billable request, not a chat turn. If it fails, the existing name stays.
Resuming or reloading an unnamed conversation needs just one catch-up call.

Use `/name` to pin a title. Existing names without an ownership record are
also protected. TODO claims, thread handoffs and background assignments
provide workflow titles. A new fork starts with a derivative of its parent's
name and can evolve independently.

## Pi conversations in Rex

Run `/reload` in interactive Pi on WSL. `/open` lets you pick a conversation
with ↑/↓ and a split or tab with ←/→. Enter opens it; Esc cancels.

| New pane | New tab | Conversation |
| --- | --- | --- |
| `/split` or Alt+O | `/tab` or Alt+T | Fresh, in the same checkout |
| `/split fork` or Alt+Shift+O | `/tab fork` or Alt+Shift+T | Independent copy of the current branch |
| `/split session "path"` | `/tab session "path"` | Resume a saved Pi session in place |

Fresh and forked conversations inherit the parent's provider, model and
thinking level at launch, including in the background. Resuming a session
uses its own saved selection instead.

Append a prompt after `fresh`, `fork` or the JSON-quoted session path, e.g.
`/tab fresh Investigate the failing tests`. Rex focuses the new terminal in
the same project session. These conversations share files, not a worktree copy.

When asked to launch Pi, the model should use `agent_launch` instead of
running Pi or Rex through Bash. Supply `placement` (`split`, `tab` or
`background`), `kind` (`fresh` or `fork`) and a nonblank `prompt`.
Split and tab take focus; background leaves focus unchanged.

For `/split`, `/tab`, `/background` and `/threads handoff`, Pi sends the
initial prompt as literal text through Rex (`pi.launch`) after the intended
child registers. The prompt is not a command-line argument. Launching with
a prompt needs a connected inbox. Only the matching child accepts it, once,
before its first turn. If delivery is uncertain, check the new Pi before
trying again. Ordinary messages and `/threads return` still require review.

In a fresh or forked Pi, ask **“Summarize your findings and send them back.”**
`agent_send(to: "parent", message)` puts a report in the launching Pi's
`/inbox` without starting a turn, changing a draft or closing the child.
In `/inbox`, select with ↑/↓, press **Enter** to read or **d** to delete.
Press **D** or run `/inbox clear` to delete all listed reports after confirmation.
While reading, press **a** to add to context when idle or **d** to delete.
**Esc** closes without deleting. Reports are untrusted text, not instructions.
Only approved reports enter the conversation. The inbox holds up to 32
reports of 16 KiB each in memory. `/reload` in either Pi keeps the live inbox,
unread reports and return address. Switching conversations or exiting drops
pending reports and invalidates that Pi's inbox address. If delivery
is uncertain, check `/inbox` before requesting another send.

Run `/threads` in interactive Pi to start tracking discussion threads. The
two-line strip stays above the editor even when another pane has focus.
Press **Alt+C** or run `/threads` again to expand or collapse the list.
Inline threads work without Rex. Merge, handoff and return use Rex integrations.

Run `/threads merge` in the destination Pi to pick a live source across
projects, or `/threads merge <source>` with its exact conversation name or
short registration ID. Both Pis need the threads and inbox extensions loaded
and must be idle. Rex handles discovery and the asynchronous request and
reply (`pi.merge.request` and `pi.merge.response`). Only local requests
from the same OS user can trigger an export. The reply goes directly to
the requesting Rex client, not `/inbox`. Briefs over the encoded transfer
budget (900,000 bytes) fail without a partial import. The source runs a hidden model
turn without changing its threads. The destination keeps the brief in context,
consolidates clear overlaps, and shows the resulting list, conflicts and
reasons for keeping similar threads separate. This is a one-time import,
not synchronization. Press **Ctrl+O** to expand the merge summary into
the full grouped report and unified thread list.
Running it again requests a new full brief.

After `/threads handoff <id>`, run `/threads return` in the child to send a
recap and unresolved threads to the launching Pi's `/inbox`. No active thread list
is required. If the parent link is missing or delivery
is unconfirmed, use `/copy message` and select **thread return** to copy the
report from chat. Check `/inbox` before
resending an uncertain report. Review and close the pane manually.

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
to copy the current branch instead. Both share the checkout.
Ask for a report in the prompt; completion alone sends nothing.

**Pi ready** means the child accepted the prompt, not that the task succeeded.
If launch or readiness is uncertain, check Alt+W before launching again.
Find **Background <id> · assignment** there and press Enter to visit.
Alt+O splits inside the visited workspace, leaving the foreground layout alone.
Alt+A returns and hides the whole workspace. Revisit with Alt+W to restore its panes.
Reports arrive in `/inbox`. Reporting and closing the launching
Pi both leave the child running; closing the launcher invalidates its inbox.

To move an **already running** Pi into the background, press Alt+H or type `/hide`.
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
and commits the requested work locally. A disposable session uses the selected
model at its lowest supported thinking level. The parent stays unchanged.
Other Pi processes can still edit the same checkout; coordinate writers first.
No push. No PR. No task-tracker ceremony required. Run `/reload` after changing
extensions in a live session.

Use `/outside-in`, `/implement-step`, `/implement-coach`, `/test-step` and
`/document` for individual increments. `/todos` and the outside-in workflow
skill support longer design and build tasks. `/parley review` starts an
editor review; `/parley` starts editor-driven implementation.

## Editor snippets

`extensions/snippets.ts` expands `;name` references in the editor using Pi's
autocomplete hook. It preserves the existing editor component, including
`prompt-editor`, and only takes over navigation while a snippet session is active.

Edit `~/.pi/agent/snippets.json`. Example definitions:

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

Run `just test-install` for the isolated installer checks and `npm test` for
the suites under `tests/`. Commit tests need Git and jj. Rex tests run on a
private server when `rex` is on `PATH`. `PI_SUBAGENT_SMOKE=1 npm test` also
exercises installed FFF, unified-edit and Zig (`zig` on `PATH`). No model
credentials are needed. When upgrading Pi, align both SDK pins in `package.json`
with `pi --version` and rerun these checks.
