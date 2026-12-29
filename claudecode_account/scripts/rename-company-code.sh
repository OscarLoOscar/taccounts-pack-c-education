#!/bin/zsh
# Safely rename an accounting company code and its local paths.
#
#   ./scripts/rename-company-code.sh --from TEST01 --to LAC --dry-run
#   ./scripts/rename-company-code.sh --from TEST01 --to LAC --yes
#   ./scripts/rename-company-code.sh --from TEST01 --to LAC --yes --migrate-dropbox --rename-historical-files
#
# What it changes:
#   - platform.db companies.code
#   - companies/<old>/ -> companies/<new>/
#   - data/inbox/<old>/ -> data/inbox/<new>/
#   - data/active-company.json (if present)
#   - dropbox_connections.root_path (and optionally moves the remote folder)
#   - .env TEST_COMPANY_CODE / LOBSTER_DEFAULT_COMPANY
#   - optionally historical PDF/HTML/JSON filenames (--rename-historical-files)
#
# What it does NOT change:
#   - company number (000), legal name, chart, document numbers
#   - historical PDF filenames inside exports (old files keep the old code)
#   - historical audit_log payloads
#   - README / docs / tests references
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

FROM=""
TO=""
YES=0
DRY_RUN=0
MIGRATE_DROPBOX=0
RENAME_HISTORICAL=0
BRIDGE_LABEL="com.claudecode.accounting.bridge"
UID_NUM="$(id -u)"

usage() {
  cat <<'EOF'
Usage: rename-company-code.sh --from OLD --to NEW [--dry-run] [--yes] [--migrate-dropbox]

  --dry-run            Print the plan only; do not change anything.
  --yes                Required for a real run.
  --migrate-dropbox    Move Dropbox /companies/OLD -> /companies/NEW
                       before updating dropbox_connections.root_path.
  --rename-historical-files
                       Rename old PDF/HTML/JSON filenames containing OLD to NEW.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --from) FROM="${2:-}"; shift 2 ;;
    --to) TO="${2:-}"; shift 2 ;;
    --yes) YES=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --migrate-dropbox) MIGRATE_DROPBOX=1; shift ;;
    --rename-historical-files) RENAME_HISTORICAL=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
done

if [[ -z "$FROM" || -z "$TO" ]]; then
  usage
  exit 1
fi
if [[ ! "$FROM" =~ '^[A-Z0-9]{2,8}$' || ! "$TO" =~ '^[A-Z0-9]{2,8}$' ]]; then
  echo "Company codes must be 2-8 uppercase letters/digits." >&2
  exit 1
fi
if [[ "$FROM" == "$TO" ]]; then
  echo "New code must differ from old code." >&2
  exit 1
fi
if [[ "$DRY_RUN" -eq 0 && "$YES" -ne 1 ]]; then
  echo "Refusing to change data without --yes (use --dry-run to preview)." >&2
  exit 1
fi

PLATFORM_DB="$ROOT/platform/platform.db"
OLD_DIR="$ROOT/companies/$FROM"
NEW_DIR="$ROOT/companies/$TO"
OLD_INBOX="$ROOT/data/inbox/$FROM"
NEW_INBOX="$ROOT/data/inbox/$TO"
ACTIVE_FILE="$ROOT/data/active-company.json"
ENV_FILE="$ROOT/.env"
STAMP="$(date '+%Y%m%d-%H%M%S')"
BACKUP_DIR="$ROOT/.locks/rename-$FROM-$TO-$STAMP"

if [[ ! -f "$PLATFORM_DB" ]]; then
  echo "Platform DB not found: $PLATFORM_DB" >&2
  exit 1
fi
if ! /usr/bin/sqlite3 "$PLATFORM_DB" "SELECT 1 FROM companies WHERE code='$FROM';" | /usr/bin/grep -q 1; then
  echo "Company code not found: $FROM" >&2
  exit 1
fi
if /usr/bin/sqlite3 "$PLATFORM_DB" "SELECT 1 FROM companies WHERE code='$TO';" | /usr/bin/grep -q 1; then
  echo "Company code already exists: $TO" >&2
  exit 1
fi
if [[ ! -d "$OLD_DIR" ]]; then
  echo "Company directory not found: $OLD_DIR" >&2
  exit 1
fi
if [[ -e "$NEW_DIR" ]]; then
  echo "Destination directory already exists: $NEW_DIR" >&2
  exit 1
fi

ROOT_PATH="$(/usr/bin/sqlite3 "$PLATFORM_DB" "SELECT root_path FROM dropbox_connections WHERE company_id=(SELECT id FROM companies WHERE code='$FROM') LIMIT 1;" 2>/dev/null || true)"
BRIDGE_LOADED=0
if launchctl print "gui/$UID_NUM/$BRIDGE_LABEL" >/dev/null 2>&1; then
  BRIDGE_LOADED=1
fi

echo "Rename company code"
echo "  from : $FROM"
echo "  to   : $TO"
echo "  db   : $PLATFORM_DB"
echo "  dir  : $OLD_DIR -> $NEW_DIR"
echo "  inbox: $OLD_INBOX -> $NEW_INBOX"
echo "  dropbox root: ${ROOT_PATH:-<none>}"
echo "  bridge loaded: $BRIDGE_LOADED"
echo "  dropbox move: $MIGRATE_DROPBOX"
echo "  rename historical filenames: $RENAME_HISTORICAL"
echo "  backup: $BACKUP_DIR"

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "DRY RUN: no changes made."
  exit 0
fi

# Stop the bridge so no writer touches the company DB during the rename.
if [[ "$BRIDGE_LOADED" -eq 1 ]]; then
  echo "Stopping bridge..."
  launchctl bootout "gui/$UID_NUM/$BRIDGE_LABEL" 2>/dev/null || true
  for _ in {1..30}; do
    pgrep -f "src/bridge/index.ts" >/dev/null 2>&1 || break
    sleep 1
  done
  if pgrep -f "src/bridge/index.ts" >/dev/null 2>&1; then
    echo "Bridge is still running; aborting." >&2
    exit 1
  fi
fi

mkdir -p "$BACKUP_DIR"
/usr/bin/sqlite3 "$PLATFORM_DB" ".backup '$BACKUP_DIR/platform.db'"
/usr/bin/sqlite3 "$OLD_DIR/accounting.db" ".backup '$BACKUP_DIR/accounting.db'"
if [[ -f "$ENV_FILE" ]]; then
  cp -p "$ENV_FILE" "$BACKUP_DIR/env"
fi
echo "Backups written to $BACKUP_DIR"

restore_bridge() {
  if [[ "$BRIDGE_LOADED" -eq 1 ]]; then
    launchctl bootstrap "gui/$UID_NUM" "$HOME/Library/LaunchAgents/$BRIDGE_LABEL.plist" 2>/dev/null || true
  fi
}
trap 'echo "Rename failed; backups: $BACKUP_DIR" >&2; restore_bridge' EXIT

# Optional Dropbox folder move. Temporarily use "/" as the company root so the
# existing `acc dropbox move` command can address /companies/OLD absolutely.
DROPBOX_MOVED=0
if [[ "$MIGRATE_DROPBOX" -eq 1 && -n "$ROOT_PATH" ]]; then
  echo "Moving Dropbox folder $ROOT_PATH -> /companies/$TO ..."
  /usr/bin/sqlite3 "$PLATFORM_DB" "UPDATE dropbox_connections SET root_path='/' WHERE company_id=(SELECT id FROM companies WHERE code='$FROM');"
  if ! "$ROOT/bin/acc" dropbox move --company "$FROM" --from "/companies/$FROM" --to "/companies/$TO"; then
    /usr/bin/sqlite3 "$PLATFORM_DB" "UPDATE dropbox_connections SET root_path='$ROOT_PATH' WHERE company_id=(SELECT id FROM companies WHERE code='$FROM');"
    echo "Dropbox move failed; restored root_path." >&2
    exit 1
  fi
  DROPBOX_MOVED=1
  /usr/bin/sqlite3 "$PLATFORM_DB" "UPDATE dropbox_connections SET root_path='/companies/$TO' WHERE company_id=(SELECT id FROM companies WHERE code='$FROM');"
fi

# Rename historical remote filenames while the company code is still OLD.
# root_path is already /companies/NEW, so pass absolute paths under NEW.
if [[ "$RENAME_HISTORICAL" -eq 1 && "$DROPBOX_MOVED" -eq 1 ]]; then
  echo "Renaming historical Dropbox filenames..."
  while IFS= read -r old_path; do
    [[ -z "$old_path" ]] && continue
    rel="${old_path#/companies/$FROM}"
    from_path="/companies/$TO$rel"
    dir="${from_path%/*}"
    base="${from_path##*/}"
    newbase="${base//$FROM/$TO}"
    [[ "$base" == "$newbase" ]] && continue
    to_path="$dir/$newbase"
    echo "  $from_path -> $to_path"
    if ! "$ROOT/bin/acc" dropbox move --company "$FROM" --from "$from_path" --to "$to_path"; then
      echo "Remote rename failed: $from_path" >&2
      exit 1
    fi
  done < <(/usr/bin/sqlite3 "$OLD_DIR/accounting.db" "SELECT dropbox_path FROM documents WHERE dropbox_path LIKE '/companies/$FROM/%' UNION SELECT dropbox_path FROM upload_items WHERE dropbox_path LIKE '/companies/$FROM/%' UNION SELECT dropbox_path FROM payments WHERE dropbox_path LIKE '/companies/$FROM/%';")
fi

# Local paths first; if this fails, nothing in the DB has changed yet.
echo "Renaming company directory..."
mv "$OLD_DIR" "$NEW_DIR"
if [[ -d "$OLD_INBOX" ]]; then
  if [[ -e "$NEW_INBOX" ]]; then
    echo "Inbox destination already exists: $NEW_INBOX" >&2
    exit 1
  fi
  echo "Renaming inbox..."
  mv "$OLD_INBOX" "$NEW_INBOX"
fi

if [[ "$RENAME_HISTORICAL" -eq 1 ]]; then
  echo "Renaming historical local export filenames..."
  /usr/bin/find "$NEW_DIR/exports" -type f -name "*$FROM*" -print | while IFS= read -r file; do
    dir="${file%/*}"
    base="${file##*/}"
    newbase="${base//$FROM/$TO}"
    [[ "$base" == "$newbase" ]] && continue
    if [[ -e "$dir/$newbase" ]]; then
      echo "Rename destination exists: $dir/$newbase" >&2
      exit 1
    fi
    mv "$file" "$dir/$newbase"
    echo "  $base -> $newbase"
  done
fi

echo "Updating company DB paths..."
COMPANY_DB="$NEW_DIR/accounting.db"
if [[ -f "$COMPANY_DB" ]]; then
  /usr/bin/sqlite3 "$COMPANY_DB" <<SQL
UPDATE invoices SET pdf_path = replace(pdf_path, '$FROM', '$TO') WHERE pdf_path LIKE '%$FROM%';
UPDATE quotations SET pdf_path = replace(pdf_path, '$FROM', '$TO') WHERE pdf_path LIKE '%$FROM%';
UPDATE quotations SET html_path = replace(html_path, '$FROM', '$TO') WHERE html_path LIKE '%$FROM%';
UPDATE bills SET pdf_path = replace(pdf_path, '$FROM', '$TO') WHERE pdf_path LIKE '%$FROM%';
UPDATE credit_notes SET pdf_path = replace(pdf_path, '$FROM', '$TO') WHERE pdf_path LIKE '%$FROM%';
UPDATE payments SET pdf_path = replace(pdf_path, '$FROM', '$TO') WHERE pdf_path LIKE '%$FROM%';
UPDATE upload_items SET local_path = replace(local_path, '$FROM', '$TO') WHERE local_path LIKE '%$FROM%';
SQL
  if [[ "$DROPBOX_MOVED" -eq 1 ]]; then
    /usr/bin/sqlite3 "$COMPANY_DB" <<SQL
UPDATE documents SET dropbox_path = replace(dropbox_path, '$FROM', '$TO') WHERE dropbox_path LIKE '%$FROM%';
UPDATE documents SET ocr_json_path = replace(ocr_json_path, '$FROM', '$TO') WHERE ocr_json_path LIKE '%$FROM%';
UPDATE payments SET dropbox_path = replace(dropbox_path, '$FROM', '$TO') WHERE dropbox_path LIKE '%$FROM%';
UPDATE payments SET ocr_json_path = replace(ocr_json_path, '$FROM', '$TO') WHERE ocr_json_path LIKE '%$FROM%';
UPDATE upload_items SET dropbox_path = replace(dropbox_path, '$FROM', '$TO') WHERE dropbox_path LIKE '%$FROM%';
SQL
  fi
fi

echo "Updating platform company code..."
/usr/bin/sqlite3 "$PLATFORM_DB" "UPDATE companies SET code='$TO' WHERE code='$FROM';"

if [[ -f "$ACTIVE_FILE" ]]; then
  echo "Updating active-company.json..."
  /usr/bin/sed -i '' "s/\"code\"[[:space:]]*:[[:space:]]*\"$FROM\"/\"code\": \"$TO\"/" "$ACTIVE_FILE"
fi

if [[ -f "$ENV_FILE" ]]; then
  echo "Updating .env default company..."
  /usr/bin/sed -i '' \
    -e "s/^TEST_COMPANY_CODE=$FROM$/TEST_COMPANY_CODE=$TO/" \
    -e "s/^LOBSTER_DEFAULT_COMPANY=$FROM$/LOBSTER_DEFAULT_COMPANY=$TO/" \
    "$ENV_FILE"
fi

if [[ "$MIGRATE_DROPBOX" -ne 1 && -n "$ROOT_PATH" ]]; then
  echo "NOTE: Dropbox root_path left as $ROOT_PATH."
  echo "      Old Dropbox files stay there; new uploads will use the same root."
  echo "      Run again with --migrate-dropbox if you want /companies/$FROM moved."
fi
if [[ "$DROPBOX_MOVED" -eq 1 ]]; then
  echo "Dropbox root updated to /companies/$TO."
fi

trap - EXIT
restore_bridge

echo "Verifying..."
"$ROOT/bin/acc" doctor >/dev/null
"$ROOT/bin/acc" company show --code "$TO" --json >/dev/null
echo "OK: $FROM -> $TO"
echo "Backups: $BACKUP_DIR"
echo
echo "Still needs manual attention:"
echo "  - historical PDFs were renamed only if --rename-historical-files was used"
echo "  - historical audit_log payloads keep $FROM"
echo "  - README/docs/tests references to $FROM should be updated"
echo "  - WhatsApp users must use /company $TO (old /company $FROM no longer resolves)"
echo "  - group bindings use company_id and resolve to $TO automatically"
