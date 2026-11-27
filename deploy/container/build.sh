#!/bin/sh
set -eu

target=desktop
tag_suffix=
if [ "${1:-}" = --chrome ]; then
    target=chrome
    tag_suffix=-chrome
    shift
fi

if [ "$#" -ne 1 ] || [ ! -f "$1" ]; then
    echo 'Usage: sh deploy/container/build.sh [--chrome] path/to/cld-os_VERSION_amd64.deb' >&2
    exit 2
fi
package=$1
version=$(dpkg-deb -f "$package" Version)
if [ "$(dpkg-deb -f "$package" Package)" != cld-os ] ||
    [ "$(dpkg-deb -f "$package" Architecture)" != amd64 ] ||
    ! printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+-[0-9a-f]{12,64}$'; then
    echo 'Expected an amd64 CLD/OS package with a release version' >&2
    exit 2
fi

directory=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
context=$(mktemp -d)
trap 'rm -r -- "$context"' EXIT
trap 'exit 1' HUP INT TERM
cp -- "$directory/Dockerfile" "$directory/entrypoint.sh" "$directory/healthcheck.py" "$directory/x11-launchers.sh" "$context/"
cp -- "$package" "$context/cld-os.deb"
docker build --platform linux/amd64 --target "$target" --build-arg "CLD_VERSION=$version" --tag "cld-os:$version$tag_suffix" "$context"
