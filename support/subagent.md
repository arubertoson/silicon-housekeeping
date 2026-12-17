# Subagent runner

`extensions/subagent.ts` is discovered through the `extensions/` link installed
by `just install`. It retains pi-amplike's collapsed progress
boxes, expanded Markdown output, tool-call previews, usage, and model badges.

The rendering was deliberately adopted from
[pasky/pi-amplike](https://github.com/pasky/pi-amplike), commit
`4019ce681df16c65e6dadb82427a0cf16c57a147`. Its required MIT notice remains in
the source header.

## Invocation

```json
{
  "tasks": ["Review ./draft.md and return a short list of corrections."],
  "tools": ["read"]
}
```

- `tasks`: independent prompts, run up to four at once. Include all necessary
  context: every child starts a fresh conversation without parent messages.
- `model`: optional exact `provider/modelId`. Otherwise inherit the parent's
  model. Thinking inherits from the parent, subject to Pi's model capability
  clamping. Unknown explicit models fail rather than falling back.
- `tools`: omitted inherits the parent's active and callable tools, except for
  delegation and interactive agent messaging/launch tools. `[]` disables all
  agent-callable tools. A nonempty list selects exact registered names only.
  Unknown names, patterns, and `+name` or
  `-name` modifiers fail before prompting.

The selection applies to every task. Children choose relevant skills through
Pi discovery. Each child owns its settings, resource loader,
conversation, and tool configuration; parent and sibling selections are unchanged.

## Native Pi behaviour

The runner uses normal SDK tools, including ordinary bash. It has no Amp
permissions, `amplike.json`, mode presets, custom settlement polling, or
compaction-resume prompts. Pi owns retries, compaction, and idle detection.
Cancellation awaits native abort; cleanup emits extension shutdown and disposes
the session. Transcripts persist in Pi's normal session storage and are linked
to the parent session when available. Results include session paths.

Children reconstruct selected tools from their registered sources rather than
rediscovering all extensions. The runner checks tool contracts and the active
and callable sets before prompting. The selected model's extension provider
registration is passed separately, even if it supplies no tools.

This is context/tool configuration, **not an OS sandbox**. Children share the
filesystem and process authority. Coordinate writers or use separate workspaces.

## Verification

```sh
npm test -- subagent.test.ts
```

Tests use real SDK resource discovery and session construction, plus synthetic
provider streams for native retry, cancellation, persistence, and cleanup checks.
They are offline and credential-free. Live providers, terminal interaction, and
end-to-end compaction have not been exercised.
