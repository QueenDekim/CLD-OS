#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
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
    "$stage/lib/systemd/system" "$stage/etc/pam.d" "$stage/etc/cld-os" "$stage/etc/X11" \
    "$stage/usr/lib/xorg/modules/input" "$stage/usr/share/xdg-desktop-portal/portals" "$stage/usr/bin" build
cp -R dist/. "$stage/usr/share/cld-os/web/"
install -m 0644 server/*.py "$stage/usr/lib/cld-os/"
install -m 0644 server/openbox.xml "$stage/usr/lib/cld-os/"
install -m 0755 deploy/cld-os "$stage/usr/bin/cld-os"
install -m 0755 deploy/init-local-tls.sh deploy/npm-proxy.sh "$stage/usr/lib/cld-os/"
printf '%s\n' "$version" > "$stage/usr/lib/cld-os/VERSION"
install -m 0644 deploy/cld.portal "$stage/usr/share/xdg-desktop-portal/portals/"
install -m 0644 deploy/cld-portals.conf "$stage/usr/share/xdg-desktop-portal/"
cc -O2 -Wall -Wextra -Werror -D_FORTIFY_SOURCE=2 -fPIE -pie -fstack-protector-strong \
   -Wl,-z,relro,-z,now -o "$stage/usr/lib/cld-os/pam-check" server/pam-check.c -lpam
xorg_cflags=$(pkg-config --cflags xorg-server)
cc -O2 -Wall -Wextra -Werror -D_FORTIFY_SOURCE=2 -fPIC -shared -fstack-protector-strong \
   $(printf '%s\n' "$xorg_cflags" | sed 's/-I/-isystem /g') -Wl,-z,relro,-z,now \
   -o "$stage/usr/lib/xorg/modules/input/cldtouch_drv.so" server/cld-touch.c
install -m 0644 deploy/cld-headless.conf "$stage/etc/X11/"
install -m 0644 deploy/*.service "$stage/lib/systemd/system/"
install -m 0644 deploy/*.socket "$stage/lib/systemd/system/"
install -m 0644 deploy/cld-os.pam "$stage/etc/pam.d/cld-os"
install -m 0644 deploy/cld-os.env "$stage/etc/cld-os/cld-os.env"
install -m 0644 deploy/web-apps.json "$stage/etc/cld-os/web-apps.json"
install -m 0755 deploy/postinst deploy/prerm "$stage/DEBIAN/"
printf '%s\n' /etc/cld-os/cld-os.env /etc/cld-os/web-apps.json /etc/pam.d/cld-os > "$stage/DEBIAN/conffiles"
printf '%s\n' 'Package: cld-os' "Version: $version" "Architecture: $arch" \
    'Maintainer: CLD/OS' 'Section: x11' 'Priority: optional' \
    'Depends: adduser, openssl, passwd, systemd, python3 (>= 3.11), python3-aiohttp, python3-gi, gir1.2-glib-2.0, gir1.2-gtk-3.0, gir1.2-gdkpixbuf-2.0, gir1.2-atspi-2.0, at-spi2-core, librsvg2-common, python3-pil, python3-xlib, libpam0g, libx11-6, dbus-bin, xserver-xorg-core, xorg-input-abi-24, xserver-xorg-video-dummy, x11-xserver-utils, openbox, xclip, xterm, iproute2, procps, util-linux, xfonts-base, x11-xkb-utils, pulseaudio, pulseaudio-utils, libopus0, ffmpeg, qt5-gtk-platformtheme, fontconfig, python3-fonttools, python3-fontforge, xdg-desktop-portal' \
    'Recommends: sudo, packagekit, iputils-ping, libgl1-mesa-dri, mangohud, qt5-xdgdesktopportal-platformtheme, qt6-xdgdesktopportal-platformtheme, xdg-desktop-portal-gtk' \
    'Description: Web desktop for Linux using real Unix accounts and per-window graphics' > "$stage/DEBIAN/control"
dpkg-deb --root-owner-group --build "$stage" "build/cld-os_${version}_${arch}.deb"
