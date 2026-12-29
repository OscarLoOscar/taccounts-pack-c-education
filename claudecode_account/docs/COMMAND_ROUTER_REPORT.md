# 政行助手 — WhatsApp Command Router Report

- Date: 2026-11-24
- Scope: company commands, reminders, legacy admin ACL, custom help
- Status: **Implemented**

---

## Target

Make the OpenClaw accounting bot usable with explicit WhatsApp commands, not
only natural language:

```text
company list / current / <CODE> / <CODE> bank show / <CODE> bank set
/remind ... /remind list / /remind Del
/admin /unadmin /allow /allow all /closeall /remove /ban /unban
/list /addgroup /ungroup /leave /myid /help
```

`<CODE>` is 2–8 uppercase letters/digits. Bare `company <CODE>` only
auto-creates for an uppercase code; use `/company <code>` for a lowercase code.

---

## Implementation

### CLI

Added to `acc company`:

- `ensure --code <CODE> [--name <NAME>] [--json]`
- `show --code <CODE> [--json]`
- `use --code <CODE> [--json]`
- `current [--json]`
- `list --json`
- `rename --json`
- `bank set --json`
- `bank show --json`

Active company state is stored in `data/active-company.json` (mode `0600`).
`company current --json` returns the active company and falls back to `LAC`
only when the stored code no longer exists.

### Shared service

`src/services/company-management.ts`:

- `ensureCompany()` creates the platform row, company DB, migrations, and chart
  of accounts if missing; safe to re-run.
- `useCompany()` validates the code and writes the active-company file.
- `getCurrentCompany()` resolves the active company with a `LAC` fallback.
- `companyToJson()` exposes only the fields needed by the WhatsApp router;
  internal IDs and timestamps are not returned.

### OpenClaw plugin

`openclaw-plugin-receipt/index.mjs` now registers:

- a `before_dispatch` hook for commands and legacy ACL gating;
- a native plugin command `/company` (visible in `/help` and `/commands`);
- `/myid` for sender/chat diagnostics;
- `company help` / `/company help` for the accounting menu;
- a reminder scheduler started at plugin registration.

Receipt image and `YES` handling now resolve the active company from
`acc company current --json` instead of hardcoding `LAC`.

### Reminders

`openclaw-plugin-receipt/lib/reminders.mjs`:

- one-off, daily, weekly, monthly, and daily news reminders;
- HKT (UTC+8) date handling;
- `/remind list`, `/remind Del <index|text|time>`,
  `/remind <text> 改為 <date> <time>`;
- natural-language `提醒我 ...` fallback;
- due checks every 30 seconds;
- one-off catch-up sends only within 24 hours; older entries are dropped;
- failed sends retry after 5 minutes;
- news uses Google News RSS, then Bing News RSS, and sends the top 3 headlines;
- delivery uses `openclaw message send --channel whatsapp` so reminders work
  from the gateway process.

### Access control

`openclaw-plugin-receipt/lib/access.mjs`:

- `~/.openclaw/accounting/access.json` (mode `0600`);
- owner `+15550009009` is always an admin and cannot be banned/unadmin'd;
- DM gate: admin or allowlist;
- group gate: group must be in `groups`; then admin/allowlist, or `groupOpen`
  for `/allow all`;
- blocked senders are silently ignored before the agent runs.

Commands:

```text
/admin <phone>       add admin
/unadmin <phone>     remove admin (owner protected)
/allow <phone>       add to allowlist
/allow all           authorise + open the current group
/closeall            close the current group
/remove <phone>      remove allowlist entry
/ban <phone>         block (owner protected)
/unban <phone>       unblock
/list                show admins / allowlist / blocklist / groups
/addgroup            authorise the current group
/ungroup             remove the current group authorisation
/leave               remove group authorisation; manual WhatsApp leave still required
```

### Skill / agent instructions

`~/.openclaw/workspace-test01/skills/accounting/SKILL.md` and `AGENTS.md` now:

- require `acc company current --json` before every accounting request;
- use `--company <COMPANY>` from that result;
- document the company commands;
- no longer assume `LAC` unless it is the active company.

---

## Verification

- `npm run typecheck`: clean
- Tests: **43/43 pass** (35 accounting/API + 8 plugin access/reminder tests)
- Manual CLI test in a temporary `LOBSTER_HOME`:
  - `company ensure` created `ACME`
  - `company use` / `current` switched to `ACME`
  - `bank set` / `bank show` persisted HSBC / ACME Ltd / 123-456-789 / FPS-123
  - `company list --json` marked the active company
- Plugin hook test with a fake OpenClaw API:
  - `company ACME` auto-created and switched
  - `company ACME bank set/show` worked
  - `/remind` add/list/delete/edit worked
  - `/admin`, `/allow`, `/ban`, `/addgroup`, `/allow all`, `/closeall`,
    `/ungroup`, `/leave` changed the ACL correctly
  - unauthorised DMs and groups were silently gated
- Gateway reload: plugin `accounting-receipt` loaded with
  `loadFailedCount=0`, `registerFailedCount=0`
- `commands.list` shows the plugin command `company`
- `openclaw message send --dry-run` accepted both E.164 and group targets

---

## Known gaps

- OpenClaw handles `/help` natively before the plugin command hook. A
  `message_sending` rewrite replaces the native help body with the accounting
  menu on WhatsApp; `company help` / `/company help` remains the deterministic
  fallback if OpenClaw changes that reply shape.
- `/leave` removes the group's ACL but cannot call WhatsApp's group-leave API
  from this plugin; the user still has to leave the group in WhatsApp.
- News reminders send RSS headlines, not an LLM-written summary.
- Reminder scheduling runs in the gateway process; if the gateway is off at the
  exact minute, daily/weekly/monthly reminders wait for the next occurrence.
  One-off reminders catch up only within 24 hours.
- Company selection is global for the OpenClaw account, not per group/user.
  A later multi-tenant phase should bind companies to users/roles.
