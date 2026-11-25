# Building and publishing CLD/OS

Set the version in `package.json` and `package-lock.json`. The build appends the short commit SHA, as in `1.0.0-0123456789ab`. For the next release, update the base version in both files first.

## Local build

On Debian 12 or Ubuntu 24.04, install Node.js 22 or later and the build dependencies.

```sh
sudo apt install gcc libc6-dev libpam0g-dev dpkg-dev git
npm ci
export CLD_VERSION="$(sh deploy/version.sh)"
export SOURCE_DATE_EPOCH="$(git show -s --format=%ct HEAD)"
VITE_CLD_VERSION="$CLD_VERSION" npm run build
sh deploy/build-deb.sh
(cd build && sha256sum "cld-os_${CLD_VERSION}_$(dpkg --print-architecture).deb" > SHA256SUMS)
```

Build releases from a committed revision. Run `sudo apt install ./build/cld-os_…_amd64.deb` to install the resulting package.

## GitHub Actions

The `Debian package` workflow builds the `amd64` package on Debian 12 and uploads it with `SHA256SUMS` as workflow artifacts. When you push a tag that exactly matches the output of `sh deploy/version.sh`, the workflow publishes the same files in a GitHub release.

```sh
version=$(sh deploy/version.sh)
git tag "$version"
git push origin main
git push origin "$version"
```

## APT archive

On the archive server, install `apt-utils`, `dpkg-dev`, `gnupg`, and Docker Compose. On its first run, `sudo sh deploy/apt/publish.sh` creates the signing key and exports the public key. Run `sudo docker compose -p cld-os-apt -f deploy/apt/compose.yaml up -d` to start the HTTP archive on the `npm-network` network. Nginx Proxy Manager forwards requests to `http://cld-os-apt:8080`.

To add a new package, pass its path to the signing script.

```sh
sudo sh deploy/apt/publish.sh /path/to/cld-os_VERSION_amd64.deb
```

The public archive is stored in `/var/lib/cld-os-apt/public`. The private signing key is stored separately in `/var/lib/cld-os-apt/gnupg` and is required for future archive releases.
