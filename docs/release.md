# Сборка и публикация CLD/OS

Версия задаётся в `package.json` и `package-lock.json`. Сборка дописывает сокращённый SHA коммита, например `1.0.0-0123456789ab`. Для следующего релиза сначала измените базовую версию в обоих файлах.

## Локальная сборка

На Debian 12 или Ubuntu 24.04 установите Node.js 22+ и зависимости сборки.

```sh
sudo apt install gcc libc6-dev libpam0g-dev dpkg-dev git
npm ci
export CLD_VERSION="$(sh deploy/version.sh)"
export SOURCE_DATE_EPOCH="$(git show -s --format=%ct HEAD)"
VITE_CLD_VERSION="$CLD_VERSION" npm run build
sh deploy/build-deb.sh
(cd build && sha256sum "cld-os_${CLD_VERSION}_$(dpkg --print-architecture).deb" > SHA256SUMS)
```

Сборку релиза запускайте из зафиксированного коммита. Команда `sudo apt install ./build/cld-os_…_amd64.deb` устанавливает получившийся пакет.

## GitHub Actions

Workflow `Debian package` собирает `amd64` на Debian 12 и прикладывает пакет с `SHA256SUMS` к запуску workflow. При отправке тега, точно совпадающего с `sh deploy/version.sh`, workflow публикует те же файлы в GitHub Release.

```sh
version=$(sh deploy/version.sh)
git tag "$version"
git push origin main
git push origin "$version"
```

## APT-архив

На сервере архива установите `apt-utils`, `dpkg-dev`, `gnupg` и Docker Compose. Для первого запуска `sudo sh deploy/apt/publish.sh` создаёт ключ и экспортирует публичную часть. Запуск `sudo docker compose -p cld-os-apt -f deploy/apt/compose.yaml up -d` поднимает HTTP-архив в сети `npm-network`. Nginx Proxy Manager проксирует его на `http://cld-os-apt:8080`.

Чтобы добавить новый пакет, передайте его подписывающему скрипту.

```sh
sudo sh deploy/apt/publish.sh /path/to/cld-os_VERSION_amd64.deb
```

Публичный каталог находится в `/var/lib/cld-os-apt/public`. Приватный ключ подписи хранится отдельно в `/var/lib/cld-os-apt/gnupg` и нужен для следующих выпусков архива.
