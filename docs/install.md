# Installing CLD/OS

The `amd64` package supports Debian 12 and Ubuntu 24.04 with systemd. On Ubuntu, enable the Universe repository to install system dependencies.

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

Sign in with your Linux account. Run `sudo cld-os allow-user USERNAME` to allow another account to sign in. Add `--admin` if the account needs access to the service configuration.

## Administration and configuration

In the WebGUI, open **Start → CLD/OS Service**. Set the bind address, port, public HTTPS origins, TLS certificate and key paths, store URL, or login group. Stage the changes, then apply them to restart the service.

### CLI

```sh
sudo cld-os config show
sudo cld-os config set --additional-origins 'https://desktop.example.org'
sudo cld-os config validate
sudo cld-os apply
```

Use `sudo cld-os start`, `sudo cld-os stop`, and `sudo cld-os restart` to manage the service. Applying the configuration ends active sessions. If the gateway health check fails, CLD/OS restores the previous configuration. Use `sudo journalctl -u cld-os-config-apply.service` to view the deferred configuration job's log.

When using a reverse proxy, add the public HTTPS origin to the additional origins and enable WebSocket support. If the proxy terminates TLS and can reach the CLD/OS listener over HTTP, clear both TLS paths with `--tls-cert '' --tls-key ''` and set the upstream protocol to HTTP. Use `--bind` to set an address reachable from the proxy. With Nginx Proxy Manager in Docker, you can use `deploy/setup-npm-bridge.sh` from the source repository to connect to the listener using local TLS.
