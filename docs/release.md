# Building and publishing CLD/OS

Set the three-part version in `package.json` and `package-lock.json`. Commit the version change before building. [`deploy/version.sh`](../deploy/version.sh) appends the short SHA of that commit to produce a package version such as `1.0.8-0123456789ab`. The build uses the same version for the Debian package and the WebGUI.

## Local build

On an `amd64` Debian 12 or Ubuntu 24.04 host, install Node.js 22 or later and the build dependencies. Run these commands from the repository root.

```sh
sudo apt install ca-certificates gcc libc6-dev libpam0g-dev dpkg-dev git pkg-config python3-pip xserver-xorg-dev
npm ci
export CLD_VERSION="$(sh deploy/version.sh)"
export SOURCE_DATE_EPOCH="$(git show -s --format=%ct HEAD)"
VITE_CLD_VERSION="$CLD_VERSION" npm run build
sh deploy/build-deb.sh
(cd build && sha256sum "cld-os_${CLD_VERSION}_$(dpkg --print-architecture).deb" > SHA256SUMS)
```

To build the Wayland variant, install `libwayland-dev libwayland-bin libxkbcommon-dev` and run `sh deploy/build-deb.sh wayland`. The package is written to `build/cld-os-wayland_${CLD_VERSION}_amd64.deb`.

Verify the files in `build/` before installing or publishing the release.

```sh
(cd build && sha256sum --check SHA256SUMS)
dpkg-deb -f "build/cld-os_${CLD_VERSION}_amd64.deb" Package Version Architecture
sudo dpkg --add-architecture i386
sudo apt update
sudo apt install "./build/cld-os_${CLD_VERSION}_amd64.deb"
```

Installing the package restarts an existing running CLD/OS service and ends its active workspaces.

### Local Docker build

On a host with Docker, build from the same `amd64` package and run the container smoke test.

```sh
sh deploy/container/build.sh "build/cld-os_${CLD_VERSION}_amd64.deb"
sh tests/smoke-container.sh "cld-os:$CLD_VERSION"
```

Pass `build/cld-os-wayland_${CLD_VERSION}_amd64.deb` to build `cld-os-wayland:$CLD_VERSION`. Run the same smoke test against that image to exercise both native Wayland and XWayland.

For a local image with Google Chrome from Google's signed APT repository, add `--chrome` before the package path. This variant is intended for local deployment under Google's browser terms. [Chrome terms](https://www.google.com/chrome/terms/)

```sh
sh deploy/container/build.sh --chrome "build/cld-os_${CLD_VERSION}_amd64.deb"
CLD_IMAGE="cld-os:$CLD_VERSION-chrome" sh deploy/container/start.sh
```

Set the [desktop account variables](install.md#run-with-docker) before starting the container. Chrome's renderer sandbox needs unprivileged user namespaces on the host and a [Docker runtime profile](install.md#docker-permissions) that allows them.

## GitHub Actions

The [release workflow](../.github/workflows/deb.yml) runs on pushes to `main`, pull requests, manual dispatches, and version-tag pushes. It builds the frontend with Node.js 22 and packages both graphics variants for `amd64` in a Debian 12 container. Separate jobs build and test each image.

To publish a release, push a tag that exactly matches `sh deploy/version.sh` for the tagged commit. The release job verifies the artifacts, pushes the Xorg image with `<version>` and `latest` and the Wayland image with `wayland-<version>` and `wayland` to `ghcr.io/queendekim/cld-os`, and attaches both `.deb` files and `SHA256SUMS` to the GitHub release.

```sh
version=$(sh deploy/version.sh)
git tag "$version"
git push origin main
git push origin "$version"
```

## APT archive

The archive host checks the latest stable GitHub release every ten minutes. It requires a successful tag build initiated and triggered by QueenDekim, checks the GitHub Actions uploader and asset digests, verifies both packages against `SHA256SUMS` and their Debian metadata, and signs a single index. An older release is rejected. The signing key stays on the archive host.

For initial setup or manual publication, the host needs `apt-utils`, `dpkg-dev`, `gnupg`, and Docker Compose. The first run creates a signing key, exports the public key, and signs the package index when given packages.

```sh
sudo sh deploy/apt/publish.sh /path/to/cld-os_VERSION_amd64.deb /path/to/cld-os-wayland_VERSION_amd64.deb

# After both packages are published, install the timer (also requires Python 3 and curl).
sudo install -d /usr/local/lib/cld-os-apt
sudo install -m 644 deploy/apt/publish.sh deploy/apt/sync.py /usr/local/lib/cld-os-apt/
sudo install -m 644 deploy/apt/cld-apt-sync.* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now cld-apt-sync.timer
sudo systemctl start cld-apt-sync.service
sudo journalctl -u cld-apt-sync.service -n 20
```

The Compose service serves `/var/lib/cld-os-apt/public` from a read-only mount. Start it on the existing `npm-network` Docker network and point the APT proxy host in Nginx Proxy Manager to `http://cld-os-apt:8080`.

```sh
sudo docker compose -p cld-os-apt -f deploy/apt/compose.yaml up -d
```

Each publication updates the signed `stable/main` index and the standalone download for the package supplied. Verify both versions by refreshing APT and running `apt-cache policy cld-os cld-os-wayland` on a host with the archive configured. [APT client setup](install.md#install-from-the-apt-repository)

Keep `/var/lib/cld-os-apt/gnupg` on the archive host so subsequent releases can use the same signing key.
