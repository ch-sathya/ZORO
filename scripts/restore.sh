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
(cd "$tmp" && sha256sum -c SHA256SUMS)
docker compose exec -T db pg_restore --list < "$tmp/database.dump" >/dev/null
tar -tf "$tmp/uploads.tar" >/dev/null
[ "$mode" = "--replace" ] || exit 0
docker compose stop app worker
docker compose exec -T db pg_restore -U zoro -d zoro --clean --if-exists --no-owner --single-transaction < "$tmp/database.dump"
docker compose run --rm --no-deps -T app sh -ec 'find /var/zoro/uploads -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +; tar -xf - -C /var/zoro/uploads' < "$tmp/uploads.tar"
docker compose start app worker
