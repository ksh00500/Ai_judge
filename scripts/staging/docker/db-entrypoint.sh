#!/bin/sh
set -eu
install -o postgres -g postgres -m 0600 /bootstrap/db.key /var/run/postgresql/staging.key
install -o postgres -g postgres -m 0644 /bootstrap/db.crt /var/run/postgresql/staging.crt
install -o postgres -g postgres -m 0644 /bootstrap/pg_hba.conf /var/run/postgresql/staging_hba.conf
set --
if [ "${AI_JUDGE_STAGING_DB_CLIENT_TLS:-0}" = 1 ]; then
  test -s /bootstrap/client-ca/ca.pem
  set -- -c ssl_ca_file=/bootstrap/client-ca/ca.pem
fi
exec docker-entrypoint.sh postgres \
  -c ssl=on \
  -c ssl_min_protocol_version=TLSv1.2 \
  -c ssl_key_file=/var/run/postgresql/staging.key \
  -c ssl_cert_file=/var/run/postgresql/staging.crt \
  -c hba_file=/var/run/postgresql/staging_hba.conf \
  -c shared_buffers=128MB \
  -c max_connections=40 "$@"
