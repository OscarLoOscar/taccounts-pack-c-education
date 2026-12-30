#!/usr/bin/env bash
# One command for the tuition-receipt confirm verification.
# TLC Sequential must pass. Other TLC configs currently fail on known bugs.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
CLOUD="$(cd "$ROOT/../../../education-cloud" && pwd)"

echo "== TLC Sequential (must pass) =="
"$ROOT/run-tlc.sh" Sequential

echo "== TLC SameReceipt (known bug: concurrent double confirm) =="
set +e
"$ROOT/run-tlc.sh" SameReceipt
same=$?
echo "== TLC TwoReceipts (known bug: concurrent overpay) =="
"$ROOT/run-tlc.sh" TwoReceipts
two=$?
echo "== TLC RetryAfterPost (known bug: crash leaves orphan / retry double-posts) =="
"$ROOT/run-tlc.sh" RetryAfterPost
retry=$?
echo "== TLC FullCrash (known bug: crash after full pay leaves receipt PENDING) =="
"$ROOT/run-tlc.sh" FullCrash
full=$?
set -e

echo "TLC exit codes: SameReceipt=$same TwoReceipts=$two RetryAfterPost=$retry FullCrash=$full"
if [[ "$same" -eq 0 || "$two" -eq 0 || "$retry" -eq 0 || "$full" -eq 0 ]]; then
  echo "A previously failing config passed. Either the bug was fixed or the model was weakened." >&2
  echo "Re-read confirmTuitionReceipt and update this skill before trusting the pass." >&2
  exit 3
fi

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
  echo "DATABASE_URL missing: TLC findings stand, real-code replay skipped" >&2
  exit 0
fi

echo "== real-code sequential guards (must hold) =="
(
  cd "$CLOUD"
  VERIFY_MODE=sequential npx tsx "$ROOT/replay.ts"
)

echo "== real-code replay of TLC counterexamples =="
(
  cd "$CLOUD"
  VERIFY_TRIALS="${VERIFY_TRIALS:-4}" npx tsx "$ROOT/replay.ts"
)
