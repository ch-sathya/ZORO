#!/usr/bin/env bash
set -euo pipefail
archive="$(realpath "${1:?backup archive required}")"
mode="${2:---check}"
[ "$mode" = "--check" ] || [ "$mode" = "--replace" ] || exit 2
cd "$(dirname "$0")/.."
umask 077
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
tar -xOzf "$archive" database.dump > "$tmp/database.dump"
tar -xOzf "$archive" uploads.tar > "$tmp/uploads.tar"
tar -xOzf "$archive" SHA256SUMS > "$tmp/SHA256SUMS"
(cd "$tmp" && sha256sum database.dump uploads.tar | diff - SHA256SUMS)
# The upload volume contains only regular files with generated UUID names.
tar --list --verbose --numeric-owner --quoting-style=escape --file "$tmp/uploads.tar" |
  awk '
    $1 ~ /^d/ && $NF == "./" && NF == 6 { next }
    $1 ~ /^-/ && $NF ~ /^\.\/[a-f0-9-]{36}$/ && NF == 6 && !seen[$NF]++ { next }
    { invalid = 1 }
    END { exit invalid }
  '
docker compose exec -T db pg_restore --list < "$tmp/database.dump" >/dev/null
[ "$mode" = "--replace" ] || exit 0
docker compose stop app worker
{
  printf 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;\n'
  docker compose exec -T db pg_restore --file=- --no-owner < "$tmp/database.dump"
} > "$tmp/restore.sql"
docker compose exec -T db psql -X -U zoro -d zoro --single-transaction -v ON_ERROR_STOP=1 < "$tmp/restore.sql"
docker compose run --rm --no-deps -T app sh -ec 'find /var/zoro/uploads -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +; tar -xf - -C /var/zoro/uploads' < "$tmp/uploads.tar"
docker compose start app worker
