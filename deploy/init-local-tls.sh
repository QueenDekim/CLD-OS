#!/bin/sh
set -eu
dir=/etc/cld-os/tls
install -d -m 0750 -o root -g cld-os "$dir"
if [ ! -e "$dir/cert.pem" ] && [ ! -e "$dir/key.pem" ]; then
    umask 027
    openssl req -x509 -newkey rsa:3072 -sha256 -days 365 -nodes \
        -subj /CN=localhost -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' \
        -keyout "$dir/key.pem" -out "$dir/cert.pem" 2>/dev/null
fi
chown root:cld-os "$dir/cert.pem" "$dir/key.pem"
chmod 0640 "$dir/cert.pem" "$dir/key.pem"
