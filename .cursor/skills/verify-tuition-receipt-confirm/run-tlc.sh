#!/usr/bin/env bash
# Run TLC on the tuition-receipt confirm model.
# Usage: run-tlc.sh [Sequential|SameReceipt|TwoReceipts|RetryAfterPost|FullCrash]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
CFG_NAME="${1:-SameReceipt}"
CFG="$ROOT/${CFG_NAME}.cfg"
SPEC="$ROOT/MC${CFG_NAME}.tla"
JAR="${TLA2TOOLS_JAR:-$ROOT/.tools/tla2tools.jar}"
PINNED_URL="https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar"

if [[ ! -f "$CFG" || ! -f "$SPEC" ]]; then
  echo "missing spec or config for $CFG_NAME" >&2
  exit 2
fi

if [[ ! -f "$JAR" ]]; then
  mkdir -p "$(dirname "$JAR")"
  echo "downloading tla2tools v1.7.4 -> $JAR"
  curl -fsSL -o "$JAR" "$PINNED_URL"
fi

WORKDIR="$(mktemp -d /tmp/tlc-tuition-receipt-XXXXXX)"
trap 'rm -rf "$WORKDIR"' EXIT

# TLC resolves INSTANCE modules from the spec directory.
cp "$ROOT/TuitionReceiptConfirm.tla" "$WORKDIR/"
cp "$SPEC" "$WORKDIR/"
cp "$CFG" "$WORKDIR/"

java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC \
  -workers 1 \
  -config "$WORKDIR/${CFG_NAME}.cfg" \
  -metadir "$WORKDIR/states" \
  "$WORKDIR/MC${CFG_NAME}.tla"
