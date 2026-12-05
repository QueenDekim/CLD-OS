#!/bin/sh
set -eu

if [ "$#" -ne 2 ]; then
    printf 'Usage: %s /path/to/W2KSP4_EN.EXE /path/to/browser-runtime\n' "$0" >&2
    exit 2
fi

archive=$(realpath -- "$1")
runtime=$(realpath -- "$2")
test -r "$runtime/index.html"
test -r "$runtime/build/wine-assembly.compat.wasm"
expected=167bb78d4adc957cc39fb4902517e1f32b1e62092353be5f8fb9ee647642de7e
actual=$(sha256sum < "$archive")
if [ "${actual%% *}" != "$expected" ]; then
    printf 'Expected the English Windows 2000 SP4 network installer. Its SHA-256 did not match.\n' >&2
    exit 1
fi

temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
for saver in scrnsave ssbezier ssmarque ssmyst ssstars; do
    7z x -y "-o$temp/packed" "$archive" "i386/$saver.sc_" >/dev/null
    7z x -y "-o$temp/unpacked" "$temp/packed/i386/$saver.sc_" >/dev/null
    test -s "$temp/unpacked/$saver.scr"
done

destination=/usr/local/share/cld-os/screensavers
install -d -m 0755 "$destination"
install -m 0644 "$temp"/unpacked/*.scr "$destination/"
install -d -m 0755 "$destination/runtime"
cp -R --no-preserve=mode,ownership "$runtime"/. "$destination/runtime/"
