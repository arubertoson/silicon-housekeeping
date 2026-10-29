set shell := ["bash", "-eu", "-o", "pipefail", "-c"]

# PI_CODING_AGENT_DIR is Pi's variable; retain PI_AGENT_DIR as a legacy fallback.

pi_agent_dir := env_var_or_default("PI_CODING_AGENT_DIR", env_var_or_default("PI_AGENT_DIR", env_var("HOME") / ".pi/agent"))

default:
    @just --list

# Preview links, seeded config, and conflicts without writing anything.
plan:
    @just --justfile {{ quote(justfile()) }} pi_agent_dir={{ quote(pi_agent_dir) }} _agent plan

# Install into a real agent directory; never overwrite unrelated files or links.
install:
    @just --justfile {{ quote(justfile()) }} pi_agent_dir={{ quote(pi_agent_dir) }} _agent install

# Exercise installation without touching the live setup.
test-install:
    bash {{ quote(justfile_directory() / "tests/install-agent.sh") }}

[private]
_agent action:
    #!/usr/bin/env bash
    set -euo pipefail
    src={{ quote(justfile_directory()) }}
    target={{ quote(pi_agent_dir) }}
    action={{ quote(action) }}
    [[ "$target" != '~' ]] || target="$HOME"
    [[ "$target" != '~/'* ]] || target="$HOME/${target:2}"
    target=$(realpath -ms -- "$target")
    src=$(realpath -- "$src")
    resolved_target=$(realpath -m -- "$target")
    [[ "$action" == plan || "$action" == install ]] || exit 2

    # Explicit allowlist: no runtime directories, dependencies, or project .pi/.
    # support/ keeps relative extension imports working through the linked tree.
    sources=(config/AGENTS.md settings.json keybindings.json snippets.json extensions support skills prompts)
    names=(AGENTS.md settings.json keybindings.json snippets.json extensions support skills prompts)
    blocked=0
    if [[ "$resolved_target" == "$src" || "$resolved_target" == "$src/"* ]]; then
        echo "BLOCKED: agent directory must be outside the source repository: $target" >&2
        blocked=1
    fi
    if [[ -L "$target" ]]; then
        echo "BLOCKED: $target must be a real directory, not a symlink" >&2
        blocked=1
    elif [[ -e "$target" && ! -d "$target" ]]; then
        echo "BLOCKED: $target is not a directory" >&2
        blocked=1
    fi
    # AGENTS.override.md would silently take precedence over the global instructions.
    if [[ -e "$target/AGENTS.override.md" || -L "$target/AGENTS.override.md" ]]; then
        echo "BLOCKED: review existing $target/AGENTS.override.md first" >&2
        blocked=1
    fi
    for i in "${!sources[@]}"; do
        source="$src/${sources[$i]}"
        dest="$target/${names[$i]}"
        if [[ ! -e "$source" ]]; then
            echo "BLOCKED: missing source $source" >&2
            blocked=1
        elif [[ -L "$dest" && "$(realpath -m -- "$dest")" == "$(realpath -m -- "$source")" ]]; then
            echo "keep link $dest"
        elif [[ -e "$dest" || -L "$dest" ]]; then
            echo "BLOCKED: existing path $dest" >&2
            blocked=1
        else
            echo "link $dest -> $source"
        fi
    done
    # prompt-editor atomically replaces modes.json and tracks currentMode in it.
    # Seed once, then leave this mutable configuration local to the installation.
    if [[ ! -f "$src/config/modes.json" ]]; then
        echo "BLOCKED: missing source $src/config/modes.json" >&2
        blocked=1
    fi
    if [[ -e "$target/modes.json" || -L "$target/modes.json" ]]; then
        echo "keep local $target/modes.json"
    else
        echo "seed $target/modes.json from $src/config/modes.json"
    fi
    if [[ "$action" == plan ]]; then
        echo "Plan only; blockers=$blocked. External package references stay in settings.json."
        exit "$blocked"
    fi
    # Complete preflight before any writes. Never overwrite conflicts.
    [[ "$blocked" == 0 ]] || exit 1
    mkdir -p -- "$target"
    for i in "${!sources[@]}"; do
        dest="$target/${names[$i]}"
        [[ -L "$dest" ]] || ln -sT -- "$src/${sources[$i]}" "$dest"
    done
    if [[ ! -e "$target/modes.json" && ! -L "$target/modes.json" ]]; then
        cp -p -- "$src/config/modes.json" "$target/modes.json"
    fi
    echo "Installed. Dependencies and external packages are not installed by this recipe."
