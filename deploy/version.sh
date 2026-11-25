#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
base=$(sed -n 's/^  "version": "\([^\"]*\)",$/\1/p' package.json)
printf '%s\n' "$base" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'
printf '%s-%s\n' "$base" "$(git rev-parse --short=12 HEAD)"
