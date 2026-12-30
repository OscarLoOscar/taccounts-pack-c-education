#!/usr/bin/env bash
# One-command formal check for Pack C leave-quota enforcement.
# Creates a throwaway PostgreSQL database, applies Prisma migrations,
# runs scripts/check.ts against the REAL education services, then drops the DB.
# Evidence is written to $EVIDENCE_DIR (default /tmp/education-formal-verify) and survives teardown.
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$SKILL_DIR/../../.." && pwd)"
CLOUD_DIR="$REPO_ROOT/education-cloud"

PGHOST="${PGHOST:-localhost}"
PGPORT="${PGPORT:-5432}"
PGUSER="${PGUSER:-$(whoami)}"
DB_NAME="taccounts_edu_verify_leave_$$_$(date +%s)"
EVIDENCE_DIR="${EVIDENCE_DIR:-/tmp/education-formal-verify}"
mkdir -p "$EVIDENCE_DIR"
export EVIDENCE_DIR

cleanup() {
  dropdb --if-exists -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" "$DB_NAME" >/dev/null 2>&1 || true
}
trap cleanup EXIT

createdb -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" "$DB_NAME"
export DATABASE_URL="postgresql://${PGUSER}@${PGHOST}:${PGPORT}/${DB_NAME}?schema=public"

cd "$CLOUD_DIR"
npx prisma migrate deploy >/dev/null
npx tsx "$SKILL_DIR/scripts/check.ts"
