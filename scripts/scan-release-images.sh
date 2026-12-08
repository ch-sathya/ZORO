#!/usr/bin/env bash
set -euo pipefail

report_dir="$(realpath -m "${1:?report directory required}")"
mkdir -p "$report_dir"
work_dir="$(mktemp -d)"
container=
remove_runtime() {
  chmod -R u+rwX "$work_dir"
  find "$work_dir" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +
}
cleanup() {
  if [ -n "$container" ]; then docker rm -v "$container" >/dev/null || true; fi
  remove_runtime
  rmdir "$work_dir"
}
trap cleanup EXIT

scan() {
  docker run --rm -v /var/run/docker.sock:/var/run/docker.sock \
    -v zoro-trivy:/root/.cache/ -v "$work_dir:/scan:ro" \
    aquasec/trivy:0.69.3 "$@" --scanners vuln --format json --quiet
}

images="$(docker compose --profile search config --images | sort -u)"
failed=0
for image in $images; do
  name="$(printf '%s' "$image" | tr -c '[:alnum:].-' '_')"
  docker image inspect --format '{{json .Id}} {{json .RepoDigests}}' "$image" > "$report_dir/$name.identity"
  scan image "$image" > "$report_dir/$name.image.json"
  container="$(docker create "$image")"
  docker export "$container" | tar --extract --no-same-owner --no-same-permissions -C "$work_dir"
  docker rm -v "$container" >/dev/null
  container=
  scan rootfs /scan > "$report_dir/$name.runtime.json"
  remove_runtime
  for report in "$report_dir/$name.image.json" "$report_dir/$name.runtime.json"; do
    count="$(jq '[.Results[]?.Vulnerabilities[]? | select(.Severity == "HIGH" or .Severity == "CRITICAL")] | length' "$report")"
    printf '%s: %s high or critical findings\n' "$(basename "$report")" "$count"
    if [ "$count" -ne 0 ]; then failed=1; fi
  done
done
exit "$failed"
