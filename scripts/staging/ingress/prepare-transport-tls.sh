#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")"

test ! -L tls
install -d -m 700 tls
exec 9>tls/setup.lock
flock 9
for service in auth invite operator-gate; do
    target="tls/$service"
    test ! -L "$target"
    if [ -d "$target" ]; then
        test -s "$target/key.pem" && test -s "$target/cert.pem"
        openssl x509 -checkend 604800 -noout -in "$target/cert.pem"
        openssl verify -purpose sslserver -verify_hostname "$service" \
            -CAfile "$target/cert.pem" "$target/cert.pem"
        continue
    fi
    temporary=$(mktemp -d "tls/.$service-XXXXXXXX")
    trap 'rm -f -- "$temporary/key.pem" "$temporary/cert.pem"; rmdir -- "$temporary"' EXIT
    openssl req -x509 -newkey rsa:2048 -noenc -sha256 -days 90 -subj "/CN=$service" \
        -addext "subjectAltName=DNS:$service,IP:127.0.0.1" \
        -addext "extendedKeyUsage=serverAuth" -addext "basicConstraints=critical,CA:FALSE" \
        -keyout "$temporary/key.pem" -out "$temporary/cert.pem"
    chmod 600 "$temporary/key.pem"
    chmod 644 "$temporary/cert.pem"
    mv -T -- "$temporary" "$target"
    trap - EXIT
done
