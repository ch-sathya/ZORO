#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
destination="${1:-backups}"
mkdir -p "$destination"
tmp="$(mktemp -d "$destination/.zoro-XXXXXX")"
cleanup() { docker compose start app worker >/dev/null; rm -rf -- "$tmp"; }
trap cleanup EXIT
docker compose stop app worker
docker compose exec -T db pg_dump -U zoro -d zoro -Fc > "$tmp/database.dump"
docker compose run --rm --no-deps -T app tar -C /var/zoro/uploads -cf - . > "$tmp/uploads.tar"
(cd "$tmp" && sha256sum database.dump uploads.tar > SHA256SUMS)
archive="$destination/zoro-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
tar -C "$tmp" -czf "$archive" database.dump uploads.tar SHA256SUMS
printf '%s\n' "$archive"
