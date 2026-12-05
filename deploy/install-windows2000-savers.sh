#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
    printf 'Usage: %s /path/to/W2KSP4_EN.EXE\n' "$0" >&2
    exit 2
fi

archive=$(realpath -- "$1")
expected=167bb78d4adc957cc39fb4902517e1f32b1e62092353be5f8fb9ee647642de7e
actual=$(sha256sum < "$archive")
if [ "${actual%% *}" != "$expected" ]; then
    printf 'Expected the English Windows 2000 SP4 network installer. Its SHA-256 did not match.\n' >&2
    exit 1
fi

temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
for saver in scrnsave ss3dfo ssbezier ssflwbox ssmarque ssmaze ssmyst sspipes ssstars sstext3d; do
    7z x -y "-o$temp/packed" "$archive" "i386/$saver.sc_" >/dev/null
    7z x -y "-o$temp/unpacked" "$temp/packed/i386/$saver.sc_" >/dev/null
    test -s "$temp/unpacked/$saver.scr"
done

destination=/usr/local/share/cld-os/screensavers
install -d -m 0755 "$destination"
install -m 0644 "$temp"/unpacked/*.scr "$destination/"
