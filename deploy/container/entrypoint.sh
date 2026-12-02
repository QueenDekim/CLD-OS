#!/bin/bash
set -eu

account=${CLD_USERNAME:-desktop}
admin=${CLD_ADMIN:-1}
password=${CLD_PASSWORD-}
password_in_environment=${CLD_PASSWORD+x}
unset CLD_PASSWORD

if [[ ! $account =~ ^[a-z_][a-z0-9_-]{0,30}$ ]]; then
    echo 'CLD_USERNAME must be a Linux account name' >&2
    exit 2
fi
if [[ $admin != 0 && $admin != 1 ]]; then
    echo 'CLD_ADMIN must be 0 or 1' >&2
    exit 2
fi
if entry=$(getent passwd "$account"); then
    IFS=: read -r _ _ uid _ _ _ _ <<<"$entry"
    if [[ $uid != 1000 ]]; then
        echo 'CLD_USERNAME must identify the container desktop account (UID 1000)' >&2
        exit 2
    fi
    IFS=: read -r _ current_password _ <<<"$(getent shadow "$account")"
else
    current_password='!'
fi

if [[ $current_password == '!' || $current_password == '*' || -z $current_password ]]; then
    if [[ -z $password_in_environment ]]; then
        password_file=${CLD_PASSWORD_FILE:-/run/secrets/cld-os-password}
        if [[ ! -r $password_file ]]; then
            echo 'Set CLD_PASSWORD or mount the initial password at CLD_PASSWORD_FILE' >&2
            exit 2
        fi
        password=$(cat -- "$password_file")
    fi
    if [[ -z $password || $password == *$'\n'* || $password == *$'\r'* ]]; then
        echo 'The initial desktop password must be a non-empty single line' >&2
        exit 2
    fi
    if [[ -z $entry ]]; then
        useradd --create-home --uid 1000 --user-group --shell /bin/bash "$account"
    fi
    printf '%s:%s\n' "$account" "$password" | chpasswd
fi
unset password entry current_password
if [[ $admin == 1 ]]; then
    usermod --append --groups cld-os-login,cld-os-admin,sudo "$account"
else
    usermod --append --groups cld-os-login "$account"
    groups=" $(id -Gn "$account") "
    for group in cld-os-admin sudo; do
        if [[ $groups == *" $group "* ]]; then
            gpasswd --delete "$account" "$group"
        fi
    done
fi

export CLD_GATEWAY_USER=cld-os CLD_LOGIN_GROUP=cld-os-login CLD_SOCKET=/run/cld-os/broker.sock
export CLD_TLS_CERT=${CLD_TLS_CERT:-/etc/cld-os/tls/cert.pem}
export CLD_TLS_KEY=${CLD_TLS_KEY:-/etc/cld-os/tls/key.pem}
if [[ $CLD_TLS_CERT == /etc/cld-os/tls/cert.pem && $CLD_TLS_KEY == /etc/cld-os/tls/key.pem ]]; then
    /usr/lib/cld-os/init-local-tls.sh
fi
install -d -m 0755 /run/cld-os
install -d -m 0750 -o cld-os -g cld-os /var/lib/cld-os/apps
install -d -m 1777 -o root -g root /tmp/.X11-unix

services=()
stop_services() {
    trap '' TERM INT
    if (("${#services[@]}")); then
        kill -TERM "${services[@]}" 2>/dev/null || true
        wait "${services[@]}" 2>/dev/null || true
    fi
}
trap 'stop_services; exit 0' TERM INT

/usr/bin/python3 -E /usr/lib/cld-os/broker.py &
services+=("$!")
setpriv --reuid=cld-os --regid=cld-os --init-groups --no-new-privs \
    /usr/bin/python3 -E /usr/lib/cld-os/gateway.py &
services+=("$!")

status=0
wait -n "${services[@]}" || status=$?
stop_services
if (( status == 0 )); then
    status=1
fi
exit "$status"
