#!/usr/bin/env bash
set -euo pipefail

pattern='hab''by|zhang''weichen|/U''sers/|Box''ing|gpt-6\.''2|gemini-4-''neon|xai-''[A-Za-z0-9]{20,}|DISCORD_''TOKEN|Ame''X'
public_identity='(^|[^[:alnum:]_])realamex([^[:alnum:]_]|$)'
export LC_ALL=C
status=0
hits=$(git grep "$@" -In -i -E "$pattern") || status=$?
if [[ $status -gt 1 ]]; then exit "$status"; fi
if [[ $status -eq 1 ]]; then exit 0; fi
if printf '%s\n' "$hits" | sed -E "s/$public_identity/\1PUBLIC_ACCOUNT\2/g" | grep -iE "$pattern" | cut -d: -f1,2; then
    # The pipeline is successful only when grep found a remaining match (pipefail).
    echo 'Sensitive content detected at the listed locations.' >&2
    exit 1
fi
