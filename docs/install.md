# Installing CLD/OS

The `amd64` package supports Debian 12 and Ubuntu 24.04 with systemd. On Ubuntu, enable the Universe repository so APT can install the dependencies. The package installs the WebGUI, the PAM broker, the `cld-os` administration command, and runtime dependencies such as Xvfb and FFmpeg. A headless host can use software H.264 encoding.

## Install from the APT repository

Install the tools for downloading and verifying the public key.

```sh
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

## Install from a `.deb` file

```sh
curl -fsSLo cld-os_amd64.deb https://cld-apt.dekimdev.ru/cld-os_amd64.deb
sudo apt install ./cld-os_amd64.deb
```

If you already downloaded the `.deb` file, pass its path to `sudo apt install ./package-name.deb`. APT installs dependencies from the configured system repositories. GitHub releases include the package checksum in `SHA256SUMS`.

## Upgrade

For an APT installation, refresh the index and upgrade CLD/OS.

```sh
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

## Administration and configuration

In the WebGUI, open **Start → CLD/OS Service**. Set the bind address, port, public HTTPS origins, TLS certificate and key paths, store URL, or login group. Stage the changes, then apply them to restart the service.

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

## App store

Set the store URL in **CLD/OS Service** or stage it using `sudo cld-os config set --store-url STORE_HTTPS_ORIGIN`, then apply the configuration. Use a different HTTPS origin from the shell. Allow the shell's origin in the registry and use same-site origins for media playback. The hosted registry's catalog is available at [`/v1/apps`](https://cld-store.dekimdev.ru/v1/apps).

## Verify the installation

```sh
cld-os --version
cld-os status
sudo cld-os config validate
curl -fsS --cacert /etc/cld-os/tls/cert.pem https://localhost:18443/health
```

Use the configured listener address and certificate for the last command. The health response includes `"broker_socket": true` when the gateway can see the broker socket. For startup errors, check `journalctl -u cld-os.service -u cld-os-broker.service`.
