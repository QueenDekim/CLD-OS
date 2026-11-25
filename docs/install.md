# Установка CLD/OS

Пакет `amd64` для Debian 12 и Ubuntu 24.04 с systemd. На Ubuntu репозиторий Universe должен быть включён для установки системных зависимостей.

## Через APT-репозиторий

Установите утилиты для загрузки и проверки публичного ключа.

```sh
sudo apt update
sudo apt install ca-certificates curl gnupg
```

Загрузите ключ и сверьте его отпечаток `CC97 A58B 0932 5662 10D2 0166 8AF1 2E97 EF73 DA80`.

```sh
curl -fsSLo cld-os-archive-keyring.gpg https://cld-apt.dekimdev.ru/cld-os-archive-keyring.gpg
gpg --show-keys --fingerprint cld-os-archive-keyring.gpg
sudo install -D -m 0644 cld-os-archive-keyring.gpg /etc/apt/keyrings/cld-os.gpg
```

Добавьте источник с отдельным ключом подписи и установите пакет.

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

## Из `.deb`-файла

```sh
curl -fsSLo cld-os_amd64.deb https://cld-apt.dekimdev.ru/cld-os_amd64.deb
sudo apt install ./cld-os_amd64.deb
```

Если `.deb` уже скачан, передайте его путь команде `sudo apt install ./имя-пакета.deb`. APT установит зависимости из настроенных системных репозиториев. Для релизов на GitHub контрольная сумма находится в `SHA256SUMS` рядом с пакетом.

## Первый запуск

Выполните инициализацию из обычной учётной записи Linux. Параметр `--admin` даёт доступ к настройкам самой службы в WebGUI.

```sh
sudo cld-os init --user "$USER" --admin
cld-os --version
cld-os status
```

По умолчанию CLD/OS слушает `127.0.0.1:18443` и создаёт локальный самоподписанный сертификат. На другом компьютере откройте SSH-туннель к серверу и перейдите на `https://localhost:18443`. Для публичного доступа настройте HTTPS-прокси, доверенный браузером.

```sh
ssh -N -L 127.0.0.1:18443:127.0.0.1:18443 YOUR_LINUX_USER@YOUR_HOST
```

Вход выполняется под Linux-пользователем. Для дополнительной учётной записи `sudo cld-os allow-user ИМЯ` разрешает вход. Добавьте `--admin`, если ей нужен доступ к конфигурации службы.

## Управление и настройка

В WebGUI откройте **Пуск → Служба CLD/OS**. Укажите адрес, порт, публичные HTTPS-адреса, пути к TLS-сертификату и ключу, адрес магазина или группу входа. Подготовьте изменения, затем примените их с перезапуском службы.

### CLI

```sh
sudo cld-os config show
sudo cld-os config set --additional-origins 'https://desktop.example.org'
sudo cld-os config validate
sudo cld-os apply
```

Команды `sudo cld-os start`, `sudo cld-os stop` и `sudo cld-os restart` управляют сервисом. Применение конфигурации завершает открытые сеансы. При ошибке проверки шлюза CLD/OS восстанавливает предыдущую конфигурацию. Журнал отложенного применения доступен через `sudo journalctl -u cld-os-config-apply.service`.

При использовании обратного прокси укажите браузерный HTTPS-адрес среди дополнительных адресов и разрешите WebSocket. Если TLS завершается на прокси и он может подключиться к слушателю по HTTP, очистите оба пути TLS через `--tls-cert '' --tls-key ''` и поменяйте протокол upstream на HTTP. Параметр `--bind` задаёт адрес, доступный прокси. Для Nginx Proxy Manager в Docker можно использовать `deploy/setup-npm-bridge.sh` из исходников с локальным TLS.
