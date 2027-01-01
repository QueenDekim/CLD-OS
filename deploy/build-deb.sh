#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
variant=${1:-x11}
case "$variant" in
    x11) package=cld-os; alternative=cld-os-wayland ;;
    wayland) package=cld-os-wayland; alternative=cld-os ;;
    *) echo 'Usage: sh deploy/build-deb.sh [x11|wayland]' >&2; exit 2 ;;
esac
test -f dist/index.html
version=${CLD_VERSION:-$(sh deploy/version.sh)}
base=$(sed -n 's/^  "version": "\([^\"]*\)",$/\1/p' package.json)
if [ "${version%-*}" != "$base" ] || ! printf '%s\n' "${version##*-}" | grep -Eq '^[0-9a-f]{12,64}$'; then
    echo 'Expected a service version of the form <major>.<minor>.<patch>-<short SHA>' >&2
    exit 1
fi
arch=$(dpkg --print-architecture)
stage=$(mktemp -d)
trap 'rm -r -- "$stage"' EXIT HUP INT TERM
install -d "$stage/DEBIAN" "$stage/usr/lib/cld-os" "$stage/usr/share/cld-os/web" \
    "$stage/lib/systemd/system" "$stage/etc/pam.d" "$stage/etc/cld-os" \
    "$stage/usr/share/xdg-desktop-portal/portals" "$stage/usr/bin" build
cp -R dist/. "$stage/usr/share/cld-os/web/"
install -m 0644 server/*.py "$stage/usr/lib/cld-os/"
python3 -m pip install --disable-pip-version-check --no-compile --no-deps --only-binary=:all: --require-hashes \
    --target "$stage/usr/lib/cld-os/vendor" -r deploy/yandex-music.requirements.txt
install -m 0755 deploy/cld-os "$stage/usr/bin/cld-os"
install -m 0755 deploy/init-local-tls.sh deploy/npm-proxy.sh "$stage/usr/lib/cld-os/"
printf '%s\n' "$version" > "$stage/usr/lib/cld-os/VERSION"
install -m 0644 deploy/cld.portal "$stage/usr/share/xdg-desktop-portal/portals/"
install -m 0644 deploy/cld-portals.conf "$stage/usr/share/xdg-desktop-portal/"
cc -O2 -Wall -Wextra -Werror -D_FORTIFY_SOURCE=2 -fPIE -pie -fstack-protector-strong \
   -Wl,-z,relro,-z,now -o "$stage/usr/lib/cld-os/pam-check" server/pam-check.c -lpam
if [ "$variant" = wayland ]; then
    for spec in virtual-keyboard:virtual-keyboard-unstable-v1 virtual-pointer:wlr-virtual-pointer-unstable-v1; do
        protocol=deploy/wayland/${spec#*:}.xml
        wayland-scanner client-header "$protocol" "$stage/${spec%:*}-client.h"
        wayland-scanner private-code "$protocol" "$stage/${spec%:*}-protocol.c"
    done
    cc -O2 -Wall -Wextra -Werror -D_FORTIFY_SOURCE=2 -fPIE -pie -fstack-protector-strong \
        -Wl,-z,relro,-z,now -I"$stage" -o "$stage/usr/lib/cld-os/cld-wayland-keyboard" \
        server/wayland-keyboard.c "$stage"/virtual-*-protocol.c \
        $(pkg-config --cflags --libs wayland-client xkbcommon)
    rm "$stage"/virtual-*-client.h "$stage"/virtual-*-protocol.c
    cc -O2 -Wall -Wextra -Werror -fPIC -shared -Wl,-z,relro,-z,now \
       -o "$stage/usr/lib/cld-os/cld-wayland-cursor.so" server/wayland-cursor.c
    install -m 0755 deploy/wayland/xwayland "$stage/usr/lib/cld-os/cld-xwayland"
    graphical='sway, xwayland, grim, wl-clipboard, wtype, libwayland-client0, libxkbcommon0'
    toolkit='qtwayland5, qt6-wayland'
    description='using headless Wayland and XWayland'
else
    install -d "$stage/etc/X11" "$stage/usr/lib/xorg/modules/input"
    install -m 0644 server/openbox.xml "$stage/usr/lib/cld-os/"
    xorg_cflags=$(pkg-config --cflags xorg-server)
    cc -O2 -Wall -Wextra -Werror -D_FORTIFY_SOURCE=2 -fPIC -shared -fstack-protector-strong \
       $(printf '%s\n' "$xorg_cflags" | sed 's/-I/-isystem /g') -Wl,-z,relro,-z,now \
       -o "$stage/usr/lib/xorg/modules/input/cldtouch_drv.so" server/cld-touch.c
    install -m 0644 deploy/cld-headless.conf "$stage/etc/X11/"
    graphical='xserver-xorg-core, xorg-input-abi-24, xserver-xorg-video-dummy, x11-xserver-utils, openbox, xclip, x11-xkb-utils'
    toolkit='qt5-gtk-platformtheme'
    description='using headless Xorg'
fi
install -m 0644 deploy/*.service "$stage/lib/systemd/system/"
install -m 0644 deploy/*.socket "$stage/lib/systemd/system/"
install -m 0644 deploy/cld-os.pam "$stage/etc/pam.d/cld-os"
install -m 0644 deploy/cld-os.env "$stage/etc/cld-os/cld-os.env"
install -m 0644 deploy/web-apps.json "$stage/etc/cld-os/web-apps.json"
install -m 0755 deploy/postinst deploy/prerm "$stage/DEBIAN/"
printf '%s\n' /etc/cld-os/cld-os.env /etc/cld-os/web-apps.json /etc/pam.d/cld-os > "$stage/DEBIAN/conffiles"
printf '%s\n' "Package: $package" "Version: $version" "Architecture: $arch" \
    'Maintainer: CLD/OS' 'Section: x11' 'Priority: optional' \
    "Conflicts: $alternative" "Replaces: $alternative" \
    "Depends: adduser, openssl, passwd, systemd, python3 (>= 3.11), python3-aiohttp, python3-smbc, python3-gi, gir1.2-glib-2.0, gir1.2-gtk-3.0, gir1.2-gdkpixbuf-2.0, gir1.2-atspi-2.0, at-spi2-core, librsvg2-common, python3-pil, python3-xlib, libpam0g, policykit-1-gnome, libx11-6, libgl1:i386, libdrm2:i386, libglx-mesa0:i386, libgl1-mesa-dri:i386, dbus-bin, xterm, iproute2, procps, util-linux, xfonts-base, pulseaudio, pulseaudio-utils, libopus0, ffmpeg, fontconfig, python3-fonttools, python3-fontforge, xdg-desktop-portal, $toolkit, $graphical" \
    'Recommends: sudo, avahi-utils, gvfs-backends, gvfs-fuse, packagekit, iputils-ping, libgl1-mesa-dri, mangohud, qt5-xdgdesktopportal-platformtheme, qt6-xdgdesktopportal-platformtheme, xdg-desktop-portal-gtk' \
    "Description: Web desktop for Linux $description" > "$stage/DEBIAN/control"
dpkg-deb --root-owner-group --build "$stage" "build/${package}_${version}_${arch}.deb"
