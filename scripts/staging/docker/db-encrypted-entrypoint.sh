#!/bin/sh
set -eu

if [ "${1:-}" = '--verify' ]; then
  root=$2
  data=$3
  mounts=$4
  devices=$5
else
  root=/var/lib/postgresql
  data=${PGDATA:?PostgreSQL data directory is required}
  mounts=/proc/self/mountinfo
  devices=/sys/dev/block
fi

refuse() {
  printf '%s\n' 'PostgreSQL startup refused: initialized data and WAL must be on the expected LUKS2 volume.' >&2
  exit 1
}

# An ordinary directory at the mount path must never trigger PostgreSQL initialization.
device=$(awk -v root="$root" '
  $5 == root { count++; device = $3 }
  END { if (count != 1 || device !~ /^[0-9]+:[0-9]+$/) exit 1; print device }
' "$mounts") || refuse
[ -r "$devices/$device/dm/uuid" ] || refuse
case $(cat "$devices/$device/dm/uuid") in
  CRYPT-LUKS2-*) ;;
  *) refuse ;;
esac

[ "$data" = "$root/18/docker" ] || refuse
[ "$(realpath -e -- "$data")" = "$data" ] || refuse
[ "$(realpath -e -- "$data/pg_wal")" = "$data/pg_wal" ] || refuse
[ "$(realpath -e -- "$data/pg_tblspc")" = "$data/pg_tblspc" ] || refuse
[ -d "$data/pg_wal" ] && [ -d "$data/pg_tblspc" ] || refuse
[ -f "$data/PG_VERSION" ] && [ ! -L "$data/PG_VERSION" ] || refuse
[ "$(cat "$data/PG_VERSION")" = 18 ] || refuse
root_device=$(stat -c '%d' -- "$root") || refuse
[ "$root_device" = "$(stat -c '%d' -- "$data")" ] || refuse
[ "$root_device" = "$(stat -c '%d' -- "$data/pg_wal")" ] || refuse
tablespaces=$(find "$data/pg_tblspc" -mindepth 1 -maxdepth 1 -print -quit) || refuse
[ -z "$tablespaces" ] || refuse

if [ "${1:-}" != '--verify' ]; then
  exec sh /bootstrap/db-entrypoint.sh
fi
