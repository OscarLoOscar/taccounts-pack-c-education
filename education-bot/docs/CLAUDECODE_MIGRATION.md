# OpenClaw → Claude Code Migration

> **2026-11-30 production rename**：company code `TEST01` → `LAC`；display/legal name `openclaw_account` → `政行助手`；local paths / `data/inbox` / Dropbox `/companies/TEST01` → `/companies/LAC`。以下歷史章節仍可能出現舊名。


- Date: 2026-11-28
- Status: **Implemented and cut over in production on 2026-11-28.**
- Decision: keep WhatsApp, keep every accounting feature, replace the OpenClaw
  gateway/plugin with a self-hosted Baileys bridge plus a Claude Code
  natural-language fallback. Local Ollama OCR is unchanged.

### Cutover record

- 2026-11-28 14:53 HKT: OpenClaw gateway and old `com.openclaw.accounting.*`
  jobs stopped; live DBs copied with `sqlite3 .backup`; bridge LaunchAgent
  started.
- WhatsApp reconnected with the migrated OpenClaw Baileys 7 auth — **no QR
  scan required**.
- Pre-cutover DB snapshot:
  `.locks/pre-cutover-20261128-145304/`.
- Rollback: `./scripts/rollback-bridge-to-openclaw.sh --yes`.
- Full step-by-step before/after report:
  `docs/MIGRATION_REPORT_2026-11-28.md`.

---

## 1. Why this shape

Claude Code is an agent harness, not a WhatsApp gateway. To keep the product
"all the same" we split the old OpenClaw monolith into two layers:

1. **Deterministic bridge** — WhatsApp transport (Baileys), command router,
   ACL, upload intake, reminders, recurring invoices. This is the old
   `openclaw-plugin-receipt` logic, de-OpenClawed. It handles ~95% of traffic
   and never needs an LLM.
2. **Claude Code fallback** — only messages that the router deliberately lets
   through (for example an allowed but unknown `/acc` subcommand). Claude Code
   runs headless (`claude -p`) with the `accounting` skill, a restricted tool
   list, and a per-message budget.

The accounting engine (`acc` CLI, SQLite, PDF, Dropbox, OCR) is untouched.

```text
WhatsApp (bot account, QR / existing OpenClaw creds)
        │  Baileys 7.0.0-rc14
        ▼
bin/bridge  (Node 26, one process)
├── router/                 deterministic command router, ACL, uploads,
│                           reminders, recurring, help, status
├── Claude runner           claude -p --output-format json
│                           session per chat, tools limited to acc + skill
├── control server          127.0.0.1:18790, token auth
└── bin/wa                  OpenClaw-compatible shim used by router/ops
        │  spawn
        ▼
acc CLI (unchanged)
├── platform/platform.db
├── companies/<CODE>/accounting.db
├── companies/<CODE>/exports/
├── data/inbox/
└── Dropbox (unchanged)
```

---

## 2. Component mapping

| Old (OpenClaw) | New | Notes |
|---|---|---|
| `openclaw gateway` | `bin/bridge` + `com.claudecode.accounting.bridge` LaunchAgent | Loopback control port only |
| `openclaw channels whatsapp` | `src/bridge/baileys.ts` | Baileys 7, same version family as OpenClaw |
| `openclaw-plugin-receipt/index.mjs` | `src/bridge/router/index.mjs` | Logic preserved; paths/config injected |
| `~/.openclaw/accounting/*.json` | `~/.claudecode-accounting/accounting/*.json` | Auto-copied on first start |
| `~/.openclaw/media/inbound` | `~/.claudecode-accounting/media/inbound` | OCR `--latest` reads both |
| `~/.openclaw/workspace-test01` | `~/.claudecode-accounting/workspace-test01` | AGENTS/SOUL/USER/memory/skills copied |
| `~/.openclaw/credentials/whatsapp/test01` | `~/.claudecode-accounting/whatsapp/test01` | Copied once; same Baileys version |
| `openclaw message send` | `bin/wa message send` → bridge HTTP | Router and ops scripts use it |
| `openclaw channels status` | `bin/wa channels status` | Same JSON shape as before |
| OpenClaw agent + Ollama text model | Claude Code headless + local Ollama OCR | OCR stays local; Claude only does language |
| OpenClaw native `/new /stop /model ...` | bridge host commands | See §4 |
| `acc` CLI | unchanged | 97 original tests still pass |

---

## 3. Feature parity

### WhatsApp commands

All commands documented in `README.md` §5 are still handled by the same router
code:

- Quote / invoice / receipt PDF previews and `YES` confirmation.
- OCR records (`/ocr`, `/ocr list`, `/ocr <id>`).
- File tree (`/tree`, `/files`), workspace lookups.
- Bank CSV (`/bankfile`).
- Company commands (`/company list|tenants|current|...`, bank show/set).
- Group onboarding (`/group bind|show|invite`, `公司名稱：...`).
- Client upload / filing (`/file`, `/skip`, `/edit`, `/match`, `/confirm`).
- Tenant / invite (`/tenant ...`, `/accept`).
- Reminders (`/remind ...`, including news and natural language “提醒我”).
- Recurring invoices (`/recurring ...`).
- Admin ACL (`/admin`, `/allow`, `/ban`, `/list`, `/addgroup`, ...).
- `/status` / `/monitor`.
- `help`, `myid`, capability queries, PDF intents.

### Native host commands

| Command | Behaviour |
|---|---|
| `/whoami` | Rewritten to the router's `/myid` |
| `/commands` | Rewritten to the router's `/help` |
| `/help` | Router help text (now says “Claude Code”) |
| `/status` | Accounting system status (same precedence as before) |
| `/new`, `/reset` | Start a new Claude session for this chat |
| `/stop` | Abort the current Claude run |
| `/model` | Show model; admins can set a per-chat model |
| `/compact` | Reset the Claude session (approximate OpenClaw behaviour) |

### Not changed

- `acc` CLI command surface.
- SQLite schema and per-company databases.
- PDF templates and naming.
- Dropbox OAuth/upload/backup/restore.
- OCR pipeline: `qwen3-vl:8b-instruct` + Tesseract + `gpt-oss:120b`, local only.
- Role matrix and invite flow.

---

## 4. Configuration

`.env` (see `.env.example`):

| Variable | Default | Purpose |
|---|---|---|
| `LOBSTER_WA_ACCOUNT` | `test01` | Single bridge account ID |
| `LOBSTER_OWNER_PHONE` | `+15550009009` | Permanent owner/admin |
| `LOBSTER_DEFAULT_COMPANY` | `TEST01` | Fallback active company |
| `WA_BRIDGE_PORT` | `18790` | Loopback control port |
| `LOBSTER_BRIDGE_HOME` | `~/.claudecode-accounting` | State/auth/media/logs |
| `LOBSTER_CLAUDE_ENABLED` | `1` | Set `0` to disable NL fallback |
| `LOBSTER_CLAUDE_MODEL` | Claude Code setting | Optional model override |
| `LOBSTER_CLAUDE_MAX_BUDGET_USD` | `1` | Per-message spend cap |
| `LOBSTER_CLAUDE_TIMEOUT_MS` | `300000` | Per-message timeout |

The bridge writes a 0600 token to `$LOBSTER_BRIDGE_HOME/bridge-token`.
`bin/wa` reads it; the control server rejects requests without it.

---

## 5. Run and cutover

### Development / first run

```bash
npm install
npm run bridge          # foreground; prints a QR on first use
```

The bridge will:

1. Create `~/.claudecode-accounting/`.
2. Copy old OpenClaw state, workspace files, and WhatsApp auth if present.
3. Start the loopback control server.
4. Connect to WhatsApp or print a QR.

Do **not** run the bridge with the same WhatsApp credentials while the
OpenClaw gateway is still running — two sessions on one account conflict.
The bridge detects a running OpenClaw gateway and refuses to start; override
only for a separate account with `LOBSTER_ALLOW_PARALLEL=1`.

### Production cutover

Review, then run:

```bash
./scripts/cutover-openclaw-to-bridge.sh --yes
```

It stops `ai.openclaw.gateway`, backs up the current DBs, copies the live DBs
from `$OPENCLAW_ROOT` (default `~/openclaw-accounting`), ensures
`LOBSTER_SECRET_KEY` is present, and installs/starts the bridge LaunchAgent.

### Rollback

```bash
./scripts/rollback-bridge-to-openclaw.sh --yes
```

It stops the bridge, copies current DBs back to `$OPENCLAW_ROOT`, and restarts
OpenClaw. New data written after cutover is preserved.

---

## 6. Security

- Control server binds `127.0.0.1` only; token required.
- `bin/wa` sends a token header; no unauthenticated send path.
- Bridge state, logs, token, and auth are 0600/0700.
- Claude Code runs with:
  - `--allowedTools` limited to `./bin/acc` and reading the accounting skill;
  - `--disallowedTools` Edit/Write/WebSearch/WebFetch/Task/Workflow;
  - `--max-budget-usd` per message;
  - per-chat session files under `$LOBSTER_BRIDGE_HOME/accounting/`.
- The agent prompt forbids reading `.env`, secrets, or printing raw JSON.
- Media sent through the shim must live under the bridge outbound directory.
- WhatsApp credentials never leave the machine; Dropbox tokens stay encrypted
  with `LOBSTER_SECRET_KEY`.

---

## 7. Tests

```bash
npm run typecheck
npm test
```

Current: **125/125 pass** (97 original accounting/plugin tests + 14 bridge
tests + 2 post-cutover numbering/recurring tests; 111/111 at cutover). Bridge
coverage:

- router dispatch (`/help`, `/myid`, ACL block, group target)
- host commands (`/new`, `/model`)
- Claude fallback for an allowed unhandled command
- Claude session create/resume/reset/model via a fake `claude` binary
- control server auth, text/media, path traversal guard
- `bin/wa` end-to-end against the control server
- legacy state/workspace/auth migration

---

## 8. Known limitations

| # | Limitation | Impact | Next step |
|---|---|---|---|
| 1 | WhatsApp Web (Baileys), not the official Cloud API | Ban/compliance risk for commercial multi-tenant use | Track B |
| 2 | One bridge process / one WhatsApp account | Same as the current test setup | Multi-account bridge later |
| 3 | Claude NL fallback is slower and costs tokens | Only used for messages the router lets through | Keep deterministic router first |
| 4 | `/compact` resets the Claude session, not true summarisation | Slightly different from OpenClaw | Use Claude Code's own compaction or a summarized handoff |
| 5 | Conversation counter is a local JSON counter, not OpenClaw's SQLite | `/list` count is approximate | Optional analytics store |
| 6 | QR re-scan may be required if the copied creds are rejected | One-time manual step | Auth migration already attempts reuse |
| 7 | Mac Studio ops scripts now depend on the bridge being up for alerts | If the bridge is down, WhatsApp alerts fail (osascript still fires) | Add a second transport later |
