#!/usr/bin/env bash
set -euo pipefail

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
unset PI_CODING_AGENT_DIR PI_AGENT_DIR

run() {
    just --justfile "$repo/justfile" "pi_agent_dir=$1" "$2" >"$tmp/output" 2>&1
}

fail() {
    echo "FAIL: $*" >&2
    exit 1
}

# A plan must not even create its target directory.
target="$tmp/agent with spaces"
run "$target" plan
[[ ! -e "$target" ]] || fail 'plan wrote to disk'
run "$target" install
for name in settings.json keybindings.json snippets.json extensions support skills prompts; do
    [[ -L "$target/$name" && "$(readlink -- "$target/$name")" == "$repo/$name" ]] || fail "missing link: $name"
done
[[ "$(readlink -- "$target/AGENTS.md")" == "$repo/config/AGENTS.md" ]] || fail 'wrong global instructions'
[[ -f "$target/modes.json" && ! -L "$target/modes.json" ]] || fail 'modes must be a real file'
cmp "$repo/config/modes.json" "$target/modes.json"
for name in auth.json trust.json sessions npm git node_modules .pi models-store.json; do
    [[ ! -e "$target/$name" ]] || fail "installed runtime state: $name"
done

# Reinstall must preserve both runtime files and locally edited mode presets.
printf '%s\n' 'local modes sentinel' >"$target/modes.json"
printf '%s\n' 'local auth sentinel' >"$target/auth.json"
run "$target" install
grep -qx 'local modes sentinel' "$target/modes.json" || fail 'overwrote modes'
grep -qx 'local auth sentinel' "$target/auth.json" || fail 'overwrote local state'

# A conflict late in the manifest must prevent ALL writes, including earlier links.
conflict="$tmp/conflict"
mkdir "$conflict"
printf '%s\n' 'keep me' >"$conflict/prompts"
if run "$conflict" install; then fail 'accepted a conflicting path'; fi
[[ ! -e "$conflict/AGENTS.md" ]] || fail 'partially installed before preflight finished'
grep -qx 'keep me' "$conflict/prompts" || fail 'overwrote conflict'
rm "$conflict/prompts"
ln -s "$tmp/missing" "$conflict/snippets.json"
if run "$conflict" install; then fail 'accepted a dangling conflicting link'; fi
[[ "$(readlink "$conflict/snippets.json")" == "$tmp/missing" ]] || fail 'overwrote dangling link'

# Never replace or write through the legacy whole-directory symlink.
legacy="$tmp/legacy"
ln -s "$repo" "$legacy"
if run "$legacy" plan; then fail 'plan accepted legacy directory symlink'; fi
if run "$legacy" install; then fail 'accepted legacy directory symlink'; fi
[[ "$(readlink "$legacy")" == "$repo" ]] || fail 'changed legacy link'
if run "$repo" install; then fail 'accepted source repository as target'; fi
ln -s "$repo" "$tmp/source-alias"
if run "$tmp/source-alias/should-not-exist" install; then fail 'accepted target through a source alias'; fi
[[ ! -e "$repo/should-not-exist" ]] || fail 'wrote through source alias'

# Instruction overrides must not silently defeat the installed global instructions.
override="$tmp/override"
mkdir "$override"
touch "$override/AGENTS.override.md"
if run "$override" install; then fail 'accepted instruction override'; fi
[[ ! -e "$override/AGENTS.md" ]] || fail 'wrote despite instruction override'

# Use Pi's actual environment variable, not just the old installer variable.
PI_CODING_AGENT_DIR="$tmp/env-agent" PI_AGENT_DIR="$tmp/wrong-agent"
export PI_CODING_AGENT_DIR PI_AGENT_DIR
just --justfile "$repo/justfile" install >"$tmp/output" 2>&1
[[ -L "$tmp/env-agent/AGENTS.md" && ! -e "$tmp/wrong-agent" ]] || fail 'wrong environment precedence'

echo 'install-agent: all checks passed'
