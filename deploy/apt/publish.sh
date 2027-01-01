#!/bin/sh
set -eu
umask 022
state=/var/lib/cld-os-apt
public=$state/public
export GNUPGHOME=$state/gnupg
install -d -m 0755 "$state" "$public"
install -d -m 0700 "$GNUPGHOME"
exec 9>"$state/publish.lock"
flock 9

identity='CLD/OS APT Archive <apt@dekimdev.ru>'
if ! gpg --batch --list-secret-keys "$identity" >/dev/null 2>&1; then
    test ! -e "$public/cld-os-archive-keyring.gpg" || { echo 'Archive signing key missing' >&2; exit 1; }
    gpg --batch --pinentry-mode loopback --passphrase '' --quick-generate-key "$identity" ed25519 sign 0 >&2
fi
fingerprint=$(gpg --batch --with-colons --list-secret-keys "$identity" | awk -F: '$1=="fpr" {print $10; exit}')
test -n "$fingerprint"
work=$(mktemp -d "$state/.publish.XXXXXXXX")
trap 'rm -r -- "$work"' EXIT HUP INT TERM
gpg --batch --export "$fingerprint" > "$work/cld-os-archive-keyring.gpg"
test -s "$work/cld-os-archive-keyring.gpg"
if [ -e "$public/cld-os-archive-keyring.gpg" ]; then
    cmp "$work/cld-os-archive-keyring.gpg" "$public/cld-os-archive-keyring.gpg"
    rm "$work/cld-os-archive-keyring.gpg"
else
    mv "$work/cld-os-archive-keyring.gpg" "$public/"
fi
printf '%s\n' "$fingerprint"
if [ "$#" -eq 0 ]; then exit 0; fi
for package do
    name=$(dpkg-deb -f "$package" Package)
    case "$name" in
        cld-os|cld-os-wayland) ;;
        *) echo 'Expected a cld-os or cld-os-wayland package' >&2; exit 2 ;;
    esac
    test "$(dpkg-deb -f "$package" Architecture)" = amd64
    version=$(dpkg-deb -f "$package" Version)
    printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+-[0-9a-f]{12,64}$'
    file="${name}_${version}_amd64.deb"
    pool=pool/main/c/$name
    index=main/binary-amd64
    install -d "$public/$pool" "$public/dists/stable/$index" "$work/$index"
    if [ -e "$public/$pool/$file" ]; then
        cmp "$package" "$public/$pool/$file"
    else
        install -m 0644 "$package" "$work/$file"
        mv "$work/$file" "$public/$pool/$file"
    fi
done
(cd "$public" && dpkg-scanpackages --multiversion pool) > "$work/$index/Packages"
gzip -n -9 -c "$work/$index/Packages" > "$work/$index/Packages.gz"
apt-ftparchive \
    -o APT::FTPArchive::Release::Origin='CLD/OS' \
    -o APT::FTPArchive::Release::Label='CLD/OS' \
    -o APT::FTPArchive::Release::Suite=stable \
    -o APT::FTPArchive::Release::Codename=stable \
    -o APT::FTPArchive::Release::Architectures=amd64 \
    -o APT::FTPArchive::Release::Components=main \
    -o APT::FTPArchive::Release::Acquire-By-Hash=yes \
    release "$work" > "$work/Release.new"
mv "$work/Release.new" "$work/Release"
gpg --batch --local-user "$fingerprint" --output "$work/InRelease" --clearsign "$work/Release"
gpg --batch --local-user "$fingerprint" --output "$work/Release.gpg" --detach-sign "$work/Release"

for metadata in Packages Packages.gz; do
    source="$work/$index/$metadata"
    for spec in SHA256:sha256sum SHA512:sha512sum; do
        algorithm=${spec%:*}
        checksum=$(${spec#*:} "$source" | cut -d' ' -f1)
        destination="$public/dists/stable/$index/by-hash/$algorithm"
        install -d "$destination"
        cp "$source" "$work/hash"
        mv "$work/hash" "$destination/$checksum"
    done
    mv "$source" "$public/dists/stable/$index/"
done
mv "$work/Release" "$work/Release.gpg" "$public/dists/stable/"
mv "$work/InRelease" "$public/dists/stable/"
for package do
    name=$(dpkg-deb -f "$package" Package)
    version=$(dpkg-deb -f "$package" Version)
    file="${name}_${version}_amd64.deb"
    target="$public/${name}_amd64.deb"
    source="$public/pool/main/c/$name/$file"
    if ! [ "$source" -ef "$target" ]; then
        ln "$source" "$work/${name}_amd64.deb"
        mv -f "$work/${name}_amd64.deb" "$public/"
    fi
    printf 'Published %s\n' "$file"
done
