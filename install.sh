#!/usr/bin/env bash
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
config=${OPENCODE_CONFIG_DIR:-}
if [[ -z "$config" ]] && command -v opencode >/dev/null; then
    config=$(opencode debug paths 2>/dev/null | sed -n 's/^config[[:space:]][[:space:]]*//p') || config=
fi
config=${config:-${XDG_CONFIG_HOME:-$HOME/.config}/opencode}

all=(prompt-toolbar grok-style-activities lovely-mermaid)
selected=()
uninstall=0
for arg in "$@"; do
    case "$arg" in
        --all) selected=("${all[@]}");;
        --prompt-toolbar|--grok-style-activities|--lovely-mermaid) selected+=("${arg#--}");;
        --uninstall) uninstall=1;;
        -h|--help) echo 'Usage: ./install.sh [--all | --prompt-toolbar --grok-style-activities --lovely-mermaid] [--uninstall]'; exit 0;;
        *) echo "Unknown option: $arg" >&2; exit 2;;
    esac
done
if [[ ${#selected[@]} -eq 0 ]]; then
    [[ $uninstall -eq 1 ]] || { echo 'Choose --all or specify plugins.' >&2; exit 2; }
    selected=("${all[@]}")
fi

for name in "${selected[@]}"; do
    target="$repo/tui-plugins/$name"
    link="$config/tui-plugins/$name"
    if [[ -L "$link" && $(readlink "$link") == "$target" ]]; then
        if [[ $uninstall -eq 1 ]]; then rm "$link"; fi
    elif [[ $uninstall -eq 0 && ( -e "$link" || -L "$link" ) ]]; then
        echo "Refusing to replace $link" >&2
        exit 1
    fi
done
[[ $uninstall -eq 0 ]] || exit 0

for name in "${selected[@]}"; do
    if [[ $name == lovely-mermaid ]]; then
        (cd "$repo/tui-plugins/$name" && bun install)
        break
    fi
done
mkdir -p "$config/tui-plugins"
for name in "${selected[@]}"; do
    target="$repo/tui-plugins/$name"
    link="$config/tui-plugins/$name"
    if [[ ! -L "$link" || $(readlink "$link") != "$target" ]]; then ln -s "$target" "$link"; fi
    printf 'Register "./tui-plugins/%s" in the plugins array of %s/cli.json.\n' "$name" "$config"
done
