# Party Numbering + Recurring Group Delivery

- Date: 2026-11-28
- Status: Implemented; bridge restart required to activate.

---

## 1. Party / customer number

### Before

- `/company list` numbered customers by their position in the alphabetical
  list, with 2 digits: `02 ABVD`.
- Quotes, invoices, and receipts used the **tenant** number (`TEST01` = `000`):
  - `202011280000101`
  - `INV-20201128-000-01`
  - `RCT-20201128-01`

### After

- Each party has a stable 3-digit `party_no` in the company database
  (`migration 014_party_no.sql`).
- Existing parties are numbered alphabetically, e.g.
  - `ABC` = `001`
  - `ABVD` = `002`
- New parties take the next free number.
- `/company list` displays and sorts by `party_no`:
  ```text
  001 ABC
  002 ABVD
  003 defgltd
  ...
  ```
- New document numbers use the customer/party number:
  - Quote: `202011280020101` (`YYYYMMDD` + `002` + case `01` + version `01`)
  - Invoice: `INV-20201128-002-01`
  - Receipt: `RCT-20201128-002-01`
- Legacy numbers remain readable:
  - 12-digit quotes
  - `INV-YYYYMMDD-##`
  - `RCT-YYYYMMDD-##`
- Existing documents are **not** renumbered automatically; only new documents
  use the new scheme.

### Files

- `src/db/migrations/company/014_party_no.sql`
- `src/services/parties.ts` — assign `party_no` on create
- `src/services/numbering.ts` — `nextReceiptNumber()`
- `src/services/quotes.ts` — quote number uses `party_no`
- `src/services/invoices.ts` — invoice number uses `party_no`
- `src/services/payments.ts` — receipt number uses `party_no`; legacy lookup
- `src/cli/phase2.ts` — `party list` exposes `partyNo`
- `src/bridge/router/index.mjs` — `/company list` 3-digit sorted output

---

## 2. Recurring invoice delivery

### Before

- Recurring invoice PDF was sent to the chat where `/recurring create` was run.
  For the current record that is the owner's **DM** (`+852…`).
- No per-person opt-in/out.

### After

- Recurring invoices are sent to a **group**:
  - Created inside a group → that group is stored as `groupId`.
  - Created in DM → the company's single bound group is resolved
    (`acc group find --company <CODE>`), if one exists.
  - Otherwise, set it explicitly from the target group:
    `/recurring group <id>`.
- Group delivery is always on.
- Individuals can choose a DM copy:
  - `/recurring dm on [id]`
  - `/recurring dm off [id]`
- Multiple targets are supported: group first, then each DM subscriber.
- `/recurring list` shows the group and DM subscriber count.

### New commands

```text
/recurring group <id>          set the target group (run inside that group)
/recurring group <id> <jid>    set by group JID
/recurring group <id> off      clear the group target
/recurring dm on [id]          personal DM copy on
/recurring dm off [id]         personal DM copy off
```

### Files

- `src/bridge/router/lib/recurring.mjs` — `recurringTargets()`
- `src/bridge/router/index.mjs` — group/DM commands, target expansion,
  scheduler delivery, `groupId` / `dmSubscribers`
- `src/services/group-bindings.ts` — `listGroupBindingsForCompany()`
- `src/cli/group.ts` — `acc group find --company <CODE> --json`
- `README.md` §5.10 — command docs

### Existing record

Current live record:

```text
rec_1795604114056_p0yae
company TEST01 · customer ABVD · daily 10:00
```

It has no `groupId` yet. To move it to a group, run this **inside the target
group**:

```text
/recurring group rec_1795604114056_p0yae
```

Then each person who wants a DM copy runs:

```text
/recurring dm on rec_1795604114056_p0yae
```

Alternatively, bind the group to `TEST01` with `/group bind TEST01`; the
recurring scheduler will resolve that group automatically on the next run.

---

## 3. Verification

- `npm run typecheck` — clean
- `npm test` — **113/113 pass**
- Live DB migration applied: `TEST01` / `CLIENT01` `014_party_no.sql`
- Live party numbers:
  - `001 ABC`
  - `002 ABVD`
  - `003 defgltd`
  - ...
- Router `/company list` synthetic check:
  ```text
  001 ABC
  002 ABVD
  003 defgltd
  ...
  ```
- Recurring synthetic check:
  - `/recurring group rec_test 120363...@g.us` → saved `groupId`
  - `/recurring dm on rec_test` → saved `dmSubscribers`
  - `/recurring list` → `Group: 120363...@g.us` / `DM copy: 1 人`

---

## 4. Deployment

1. Code changes are in the working tree.
2. Restart the bridge to load them:
   ```bash
   launchctl kickstart -k gui/$(id -u)/com.claudecode.accounting.bridge
   ```
3. The next `acc` command runs `014_party_no.sql` on each company DB if not
   already applied.
4. Existing recurring record requires `/recurring group <id>` once (or a
   company group binding).
