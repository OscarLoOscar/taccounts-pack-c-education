# 政行助手 — Phase 6 Polish Report

- Date: 2026-11-24
- Scope: latency benchmark + auto WhatsApp image hook + proactive-noise cleanup
- Status: Complete

---

## 1. Latency benchmark

### Real WhatsApp image

- Sent: 2026-11-23 **18:08 GMT+8**
- Hook reply: **18:09 GMT+8**
- Image: HSBC transfer receipt, HK$***, `INV-20201124-04`
- Hook log:

```
[2026-11-23T10:09:28.300Z] ingest rin_b4d1c6e7-b7d2-4afd-bf30-97a7996f2ec8 status=pending totalMs=21699
```

### Result

| Metric | Value |
|---|---|
| Hook processing (OCR → match → SQLite → Dropbox → pending payment) | **21.699s** |
| User-observed send → summary | ~1 minute |
| Target | <60s |
| Status | ✅ Within target |

Note: the 21.7s is measured inside the hook. The user-observed time also includes
WhatsApp media download/staging and OpenClaw media description.

The `receipt confirm` latency was not measured because the user did not reply
YES. It will be measured on the next confirmed receipt.

---

## 2. Auto image hook

### What it does

A local OpenClaw plugin `accounting-receipt` uses the typed
`before_agent_reply` hook. It bypasses the model for receipt images and YES.

```
WhatsApp image
→ hook detects [media attached:] / [Image]
→ acc receipt ingest --company TEST01 --latest --json
→ hook replies with 5 bullet lines + "Reply YES to post."
→ user replies YES
→ acc receipt confirm --company TEST01 --id <ingest-id> --json
→ hook replies with the confirmation bullet list
```

No model call is involved in the critical path.

### Files

```
openclaw-plugin-receipt/
├── package.json
├── openclaw.plugin.json
└── index.mjs
```

Installed with:

```bash
openclaw plugins install --link ./openclaw-plugin-receipt --force
openclaw plugins enable accounting-receipt
```

Config:

```json5
plugins: {
  allow: ["whatsapp", "accounting-receipt"],
  entries: {
    "accounting-receipt": {
      enabled: true,
      hooks: {
        allowConversationAccess: true,
        timeouts: { before_agent_reply: 300000 }
      }
    }
  }
}
```

### Safety / state

- State file: `~/.openclaw/accounting/last-receipt.json` (0600)
- Hook log: `~/.openclaw/accounting/receipt-hook.log`
- Only the owner sender `+15550009009` and WhatsApp account `test01` are handled.
- Operations are serialized through an in-process promise queue.
- Pending state is valid for 15 minutes for direct auto-confirm.
- For a late YES, the hook runs `acc receipt list --status pending --json`:
  - exactly one pending → confirm it
  - multiple pending → list the ingest IDs and ask `YES <ingest-id>`
  - no pending → fall through to the normal agent
- Raw JSON is never sent to the user.

### Output formats

Pending:

```
- Invoice INV-YYYYMMDD-XX
- HK$<amount>
- Date YYYY-MM-DD
- Payer <payer>
- Pending payment RCT-YYYYMMDD-XX
Reply YES to post.
```

Confirmed:

```
Receipt confirmed successfully. Details:

- Receipt ID: ...
- Payment Number: ...
- Invoice Number: ...
- Quote Number: ...
- Dropbox Path: ...
- Receipt PDF: ...
```

---

## 3. Proactive-noise cleanup

After the 18:09 receipt summary, the user did not reply YES. Later messages were
not from the receipt hook:

- `NO_REPLYNO_REPLY`
- “The user never gave a YES confirmation...”
- `Automation "Proactive check (test01)" failed 2 times`

Root cause: the default **`Proactive check (test01)`** automation, scheduled
every 30 minutes, was failing with:

```
System event queue is full (20 pending). Let the session process pending events before retrying the notification.
```

That automation was disabled:

```bash
openclaw automations disable 25b8979c-ef26-4c8f-934a-f33aa05dc8f0
```

The Gateway was restarted to clear the queued system events. The remaining
`Memory Dreaming Promotion` job is `isolated` and does not deliver WhatsApp
messages.

**Expected behaviour if the user does not reply YES:** the bot should stay
silent; no journal is posted. The pending receipt remains in SQLite.

---

## 4. Current pending receipt

```
Ingest:  rin_b4d1c6e7-b7d2-4afd-bf30-97a7996f2ec8
Invoice: INV-20201124-04
Amount:  HK$***
Payment: RCT-20201125-04
Status:  pending
```

No payment/journal has been posted because the user has not replied YES.
A late YES will now work via the hook's pending-list fallback.

---

## 5. Verification

- Tests: **25/25 pass**
- Typecheck: clean
- WhatsApp channel: linked, connected, healthy
- Auto hook plugin: loaded, `before_agent_reply`, hookCount 1
- Proactive check: disabled
- Pending receipt list JSON: working
- Hook log: ingest 21.699s

---

## 6. Next

- Phase 7: credit notes, invoice/bill void, month-end close, P&L, balance
  sheet, bank statement import.
- Optional: measure `receipt confirm` latency on the next YES; add a local
  benchmark script for 10 repeated receipts.
