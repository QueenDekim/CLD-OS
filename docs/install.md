# Installing CLD/OS

The `amd64` packages support Debian 12 and Ubuntu 24.04 with systemd. On Ubuntu, enable the Universe repository so APT can install the dependencies. Both packages install the WebGUI, the PAM broker, the `cld-os` administration command, and FFmpeg. A headless host can use software H.264 encoding.

| Package | Graphics | Docker tag |
| --- | --- | --- |
| `cld-os` | Xorg with its dummy video driver | `latest` |
| `cld-os-wayland` | Headless Sway with native Wayland and XWayland | `wayland` |

Install one package per host. APT removes the other variant when switching. Both variants use `/etc/cld-os` and the same Linux accounts and home directories. Switching ends active workspaces. Use a regular Linux account for graphical Wayland sessions. The Wayland variant translates touch into pointer input and uses StatusNotifier for tray apps. Popup content is visible within its parent window's streamed bounds. Select Xorg if you need XEmbed, automatic pointer capture, or native multitouch forwarding.

## Install from the APT repository

Enable i386 before installing either amd64 package. APT needs the 32-bit OpenGL, GLX, Mesa DRI and DRM libraries for applications with 32-bit components. Docker images already include them.

```sh
sudo dpkg --add-architecture i386
sudo apt update
sudo apt install ca-certificates curl gnupg
```

Download the public key and verify that its fingerprint is `CC97 A58B 0932 5662 10D2 0166 8AF1 2E97 EF73 DA80`.

```sh
curl -fsSLo cld-os-archive-keyring.gpg https://cld-apt.dekimdev.ru/cld-os-archive-keyring.gpg
gpg --show-keys --fingerprint cld-os-archive-keyring.gpg
```

Install the key after verifying the fingerprint.

```sh
sudo install -D -m 0644 cld-os-archive-keyring.gpg /etc/apt/keyrings/cld-os.gpg
```

Add the APT source with its dedicated signing key and install the package.

```sh
sudo tee /etc/apt/sources.list.d/cld-os.sources >/dev/null <<'EOF'
Types: deb
URIs: https://cld-apt.dekimdev.ru
Suites: stable
Components: main
Architectures: amd64
Signed-By: /etc/apt/keyrings/cld-os.gpg
EOF

sudo apt update
sudo apt install cld-os
```

For Wayland, install `sudo apt install cld-os-wayland` from the same signed archive. If switching from an existing package, enable the service again with `sudo systemctl enable --now cld-os.service`.

## Install from a `.deb` file

```sh
curl -fsSLo cld-os_amd64.deb https://cld-apt.dekimdev.ru/cld-os_amd64.deb
sudo dpkg --add-architecture i386
sudo apt update
sudo apt install ./cld-os_amd64.deb
```

If you already downloaded the `.deb` file, pass its path to `sudo apt install ./package-name.deb`. APT installs dependencies from the configured system repositories. GitHub releases include the package checksum in `SHA256SUMS`.

The standalone Wayland package is available as `https://cld-apt.dekimdev.ru/cld-os-wayland_amd64.deb`.

## Run with Docker

Both `linux/amd64` images run CLD/OS on Debian 12. The container starts the gateway and PAM broker, then launches the selected headless graphics backend. Sign in with a Linux account inside the container. See the native installation above for managing host services through systemd.

The container includes Wine for 32-bit and 64-bit Windows programs, Xvfb, and X11 utilities such as XClock, XEyes, XCalc, and XEdit. Use Docker Engine with Docker Compose v2. Docker uses the host's runtime defaults for capabilities, seccomp, and devices. The container has a writable filesystem, network access through Docker's bridge, and password-authenticated `sudo` for the desktop account by default. [Docker runtime options](https://docs.docker.com/engine/containers/run/#runtime-privilege-and-linux-capabilities)

Set the desktop account when creating the container. Both image tags use the same variables.

| Variable | Value |
| --- | --- |
| `CLD_USER` | Desktop Linux account. Defaults to `cld`. |
| `CLD_PASSWORD` | Initial desktop password. Defaults to `change_me`. |
| `CLD_USER_SUDO` | `true` by default. Grants password-authenticated `sudo` and access to CLD/OS administration in WebGUI. |
| `CLD_ADMIN_USER` | Primary administrator account. Defaults to `root`. A named administrator gets a separate Linux account with `sudo`. |
| `CLD_ADMIN_PASSWORD` | Initial administrator password. If omitted, CLD/OS generates one in `/var/lib/cld-os-config/admin-password` with root-only file permissions. |
| `CLD_ROOT_ACCESS` | `false` by default. Set `true` to allow WebGUI sign-in as `root`. |
| `PUBLIC` | `false` by default. With the Compose launcher, set `true` to publish the WebGUI on a host address. |
| `PUBLIC_IP` | Address to listen on when `PUBLIC=true`. Defaults to `0.0.0.0`. |
| `PUBLIC_HTTPS_ADDRESS` | Browser-visible HTTPS origin. Defaults to `https://localhost:18443`. |
| `ADDITIONAL_HTTPS_ADDRESS` | Additional allowed HTTPS origin. Leave unset for none. Separate multiple origins with spaces. |
| `CLD_HOST_PORT` | Published port in Compose. Defaults to `18443`. |

Run the following in Bash to start the Xorg image with an administrator account.

```bash
git clone https://github.com/QueenDekim/CLD-OS.git
cd CLD-OS
read -r -s -p 'Initial desktop password: ' CLD_PASSWORD
printf '\n'
export CLD_PASSWORD
docker compose -f deploy/container/compose.yaml up -d --wait
```

For Wayland and XWayland, use the same commands with this launch command.

```sh
docker compose -f deploy/container/compose.yaml -f deploy/container/compose.wayland.yaml up -d --wait
```

Unset `CLD_PASSWORD` when you finish. Set `CLD_IMAGE` to an image tag from [GitHub Releases](https://github.com/QueenDekim/CLD-OS/releases) to pin a version. For multiple instances, use distinct `COMPOSE_PROJECT_NAME` and `CLD_HOST_PORT` values. Include the same Compose files and project name in later Compose commands.

Docker administrators can read container environment variables. To use a mounted password file, omit `CLD_PASSWORD` and mount the file read-only at `/run/secrets/cld-os-password`. Set `CLD_PASSWORD_FILE` to use a different path inside the container.

Retrieve the generated administrator password with `docker compose -f deploy/container/compose.yaml exec -T desktop cat /var/lib/cld-os-config/admin-password`. To carry an existing desktop account forward, set `CLD_USER` to its current name. The older `CLD_USERNAME`, `CLD_ADMIN`, `CLD_ALLOW_ROOT_LOGIN`, `CLD_ORIGIN`, and `CLD_ADDITIONAL_ORIGINS` variables are still accepted when the corresponding new variable is omitted.

For direct access from another machine, replace the example address with an IP assigned to your Docker host and set the HTTPS origin used by your browser. Set a deployment password before publishing the port.

```sh
export PUBLIC=true PUBLIC_IP=192.0.2.10 PUBLIC_HTTPS_ADDRESS=https://192.0.2.10:18443
sh deploy/container/start.sh
```

The launcher binds the published port to `PUBLIC_IP` on the host. Plain `docker compose up` publishes on loopback by default. For direct `docker run` with bridge networking, set the container's `PUBLIC=true PUBLIC_IP=0.0.0.0` and use `-p HOST_IP:18443:18443` to choose the host address.

Open [https://localhost:18443](https://localhost:18443) (or the chosen host port) and sign in with the configured account. In an administrator's WebGUI terminal, run `sudo apt update` before installing packages with `sudo apt install PACKAGE`. Download a local `.deb` such as Google Chrome from the vendor and install it with `sudo cld-os install-deb ~/Downloads/package.deb`. This lets APT read the package with its sandbox even when the home directory is private. Apps with desktop entries appear in Programs after installation. Opening Programs refreshes the list immediately.

CLD/OS generates a self-signed certificate on first start. To check health using that certificate, copy it from the container. For access from another machine, use an SSH tunnel or the HTTPS proxy setup below.

```sh
docker compose -f deploy/container/compose.yaml cp desktop:/etc/cld-os/tls/cert.pem ./cld-os-local.crt
curl -fsS --cacert ./cld-os-local.crt https://localhost:18443/health
docker compose -f deploy/container/compose.yaml logs desktop
```

For Nginx Proxy Manager, add the following override to either launch command. Set `CLD_PROXY_NETWORK` if Nginx Proxy Manager uses a Docker network other than `npm-network`.

```sh
export PUBLIC_HTTPS_ADDRESS=https://desktop.example.org
docker compose -f deploy/container/compose.yaml -f deploy/container/compose.npm.yaml up -d --wait
```

Set the proxy upstream to HTTPS at `cld-os-desktop:18443` (or `<project-name>-desktop:18443`), enable WebSocket forwarding, and configure a browser-trusted certificate for the public hostname. Set `ADDITIONAL_HTTPS_ADDRESS=https://localhost:18443` if you also use local access.

To show a host folder as an external drive on the desktop, add a bind mount under `/media` in a Compose override. The desktop account needs access to the source folder. The last path segment becomes the drive name.

```yaml
services:
  desktop:
    volumes:
      - "/srv/shared:/media/Shared"
```

To upgrade, run `docker compose pull` and then `docker compose up -d --wait` using the same Compose files, project name, and account settings. The home volume keeps files, desktop settings, and the account's list of installed WebGUI apps. The apps volume keeps the downloaded WebGUI app packages. The TLS volume keeps the certificate and its key.

A restart keeps the existing Linux password. A replacement container creates the account with the initial password supplied at deployment. If you changed the password in WebGUI, update the deployment variable or mounted file before replacing the container. Debian packages installed with APT are part of the container's writable layer. Include them in a derived image if they need to be present in replacement containers.

Open **CLD/OS Service** to see the running container services and edit the HTTPS origin and TLS settings. Applying changes restarts the CLD/OS processes inside Docker. The configuration volume stores the generated administrator password and applied settings. Set the bind address and port through Docker. The equivalent configuration CLI is available as `sudo cld-os config show`, `sudo cld-os config set`, and `sudo cld-os apply`.

### Docker permissions

Use a Compose override to select the Docker permissions for your deployment. For example, an administrator can supply a custom seccomp profile to grant the system calls an application needs or to restrict a shared instance. Docker's default profile blocks some namespace operations. [Docker seccomp documentation](https://docs.docker.com/engine/security/seccomp/)

```yaml
services:
  desktop:
    security_opt:
      - seccomp=/absolute/path/to/profile.json
```

In a trusted deployment, you can select `seccomp=unconfined` to run with the syscall filter off. The equivalent `docker run` flag is `--security-opt seccomp=unconfined`. Docker capabilities and other host policies still apply.

## Upgrade

For an APT installation, refresh the index and upgrade CLD/OS.

```sh
sudo dpkg --add-architecture i386
sudo apt update
sudo apt install --only-upgrade cld-os
cld-os --version
```

For a standalone installation, install the newer `.deb` with the same command used for the first installation. Upgrading a running installation restarts CLD/OS and ends active workspaces.

## First launch

Initialize CLD/OS from a regular Linux account. The `--admin` option grants access to service settings in the WebGUI.

```sh
sudo cld-os init --user "$USER" --admin
cld-os --version
cld-os status
```

By default, CLD/OS listens on `127.0.0.1:18443` and creates a local self-signed certificate. From another computer, open an SSH tunnel to the server and go to `https://localhost:18443`. For public access, configure an HTTPS proxy with a certificate your browser trusts.

```sh
ssh -N -L 127.0.0.1:18443:127.0.0.1:18443 YOUR_LINUX_USER@YOUR_HOST
```

Sign in with a regular Linux account. CLD/OS authenticates through PAM and checks membership in the configured login group, which defaults to `cld-os-login`. Run `sudo cld-os allow-user USERNAME` to allow another account to sign in. Add `--admin` to grant access to the WebGUI service configuration through the `cld-os-admin` group.

Direct `root` sign-in is disabled by default. To enable it temporarily on a host with an active root password, set `CLD_ALLOW_ROOT_LOGIN=1` in `/etc/cld-os/cld-os.env` and restart `cld-os-broker.service` and `cld-os.service`. Root sign-in uses PAM and grants a desktop running as UID 0. Remove the setting and restart both services to revoke access and terminate existing root sessions.

## Administration and configuration

In the WebGUI, open **Start → CLD/OS Service**. Set the bind address, port, public HTTPS origins, TLS certificate and key paths, or login group. Stage the changes, then apply them to restart the service.

The package installs `/etc/cld-os/web-apps.json` as an empty JSON array. To share a web app across accounts, add an object with `name` and `url`. Use a separate HTTPS origin that allows your CLD/OS origin to frame it.

### CLI

```sh
sudo cld-os config show
sudo cld-os config set --additional-origins 'https://desktop.example.org'
sudo cld-os config validate
sudo cld-os apply
```

Use `sudo cld-os start`, `sudo cld-os stop`, and `sudo cld-os restart` to manage the service. Applying configuration restarts the broker and gateway and ends active workspaces. If the gateway health check fails, CLD/OS restores the previous configuration. Use `sudo journalctl -u cld-os-config-apply.service` to view the deferred job's log after applying settings from the WebGUI.

## Reverse proxy

Configure a browser-trusted HTTPS certificate on the proxy and enable WebSocket forwarding. Set the exact browser-facing HTTPS origin as the primary origin or add it to `--additional-origins`, without a trailing slash. Separate multiple additional origins with spaces. The proxy must also forward the file upload endpoints and event streams.

For a reverse proxy on the same host, an HTTP upstream uses a loopback listener. Set `--bind 127.0.0.1 --tls-cert '' --tls-key ''` and configure the proxy to use HTTP. Keep the browser-facing origin on HTTPS.

For Nginx Proxy Manager in Docker, use the `deploy/setup-npm-bridge.sh` helper from the source checkout with the default local HTTPS listener on port 18443. Pass the container name, its Docker network, and the public hostname. The helper configures the systemd bridge and grants the public origin access to the gateway. In Nginx Proxy Manager, set the upstream to HTTPS at the Docker network's IPv4 gateway on port 18443.

## Verify the installation

```sh
cld-os --version
cld-os status
sudo cld-os config validate
curl -fsS --cacert /etc/cld-os/tls/cert.pem https://localhost:18443/health
```

Use the configured listener address and certificate for the last command. The health response includes `"broker_socket": true` when the gateway can see the broker socket. For startup errors, check `journalctl -u cld-os.service -u cld-os-broker.service`.
