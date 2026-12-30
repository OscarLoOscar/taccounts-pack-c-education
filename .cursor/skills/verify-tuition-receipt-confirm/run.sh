#!/usr/bin/env bash
# One command for the tuition-receipt confirm verification.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
CLOUD="$(cd "$ROOT/../../../education-cloud" && pwd)"

for cfg in Sequential SameReceipt TwoReceipts RetryAfterPost FullCrash; do
  echo "== TLC $cfg (must pass) =="
  "$ROOT/run-tlc.sh" "$cfg"
done

if [[ "${SKIP_REPLAY:-}" == "1" ]]; then
  echo "SKIP_REPLAY=1: not running real-code replay"
  exit 0
fi

if [[ -z "${DATABASE_URL:-}" && -f "$CLOUD/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$CLOUD/.env"
  set +a
fi
if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "DATABASE_URL missing: TLC passed, real-code replay skipped" >&2
  exit 0
fi

echo "== real-code sequential guards (must hold) =="
(
  cd "$CLOUD"
  VERIFY_MODE=sequential npx tsx "$ROOT/replay.ts"
)

echo "== real-code replay of concurrent confirm and crash retry =="
(
  cd "$CLOUD"
  VERIFY_TRIALS="${VERIFY_TRIALS:-4}" npx tsx "$ROOT/replay.ts"
)
