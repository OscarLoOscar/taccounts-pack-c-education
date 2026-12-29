# WhatsApp 1:1 and Group Setup

- Date: 2026-11-24
- Bot: `test01` / +15550009010
- Accounting company: active company (`acc company current --json`, currently LAC / 政行助手)
- Router: `src/bridge/router` (Baileys bridge)

---

## 1. What was changed

### Bridge WhatsApp policy

There is no gateway config file. The bridge connects one WhatsApp account
(`LOBSTER_WA_ACCOUNT`, default `test01`) and forwards every DM/group message to
the router:

- DMs and groups both reach the router; the router's ACL decides who gets a
  response.
- Unauthorised DMs/groups are silently ignored.
- Group allowlisting is stored in
  `~/.claudecode-accounting/accounting/access.json` (`groups` / `groupOpen`).
- The bridge does not require a mention.

### Router group ACL fixes

- Group messages **do not need `@bot`**; every message reaches the router.
- Leading mentions such as `@bot` are stripped before command parsing, so
  `/quote`, `/invoice`, `/receipt`, `/myid`, `/addgroup` work with or without a
  mention. The leading `/` is optional; non-command text is ignored, except
  workspace folder/file requests.
- Chinese command aliases are accepted: `報價` / `報價單`, `發票`, `收據`.
- If the agent still replies with a local PDF path, the `message_sending` hook
  intercepts it, sends the PDF as a WhatsApp document, and suppresses the path
  text.
- `/addgroup` and other admin commands now work for owner/admins **even before
  the group is authorised** (previously the router blocked the command itself).
- Owner is also detected by the WhatsApp LID mapping, not only the phone number,
  so group commands work when WhatsApp exposes a LID sender id.
- `/myid` is available to any non-blocked sender (useful for onboarding a
  group).
- Image/receipt handling is now gated by the same group access check, so an
  unauthorised group is silently ignored instead of receiving
  “只有 owner 可以上傳收據”.

---

## 2. Use the bot in a 1:1 chat

The owner can use the bot directly:

```text
/quote testtest service 2 200 SSERVER 1 500 POPO 5 1000
/receipt RCT-20201125-04
/invoice 2026112404
/myid
```

Other staff in 1:1:

1. They send a message to +15550009010.
2. The bridge delivers it to the router; unknown DMs are silently ignored by
   the ACL.
3. In the bot chat, owner sends `/allow <their-phone>` to put them on the
   accounting allowlist.
4. They can then use the bot.

> The bridge has no separate pairing layer. The router's allowlist/blocklist
> is the only DM gate, so protect the owner phone and the access file.

---

## 3. Add the bot to a group

1. Add **+15550009010** to the WhatsApp group.
2. In the group, send:
   ```text
   /myid
   ```
   The bot replies with `Sender`, `Chat` (the group JID, ending in `@g.us`),
   `Channel`, `Account`.
3. As owner, send:
   ```text
   /addgroup
   ```
   The bot replies `✅ 已授權此群組...`.
4. Choose who can use the bot:
   - **All group members**: `/allow all` (opens the group).
   - **Specific members**: `/allow <phone>` for each phone number.
   - **Close again**: `/closeall`.
5. Test in the group:
   ```text
   /quote testtest service 2 200 SSERVER 1 500 POPO 5 1000
   /receipt RCT-20201125-04
   /invoice 2026112404
   ```

PDFs are sent back to the **same group**.

---

## 4. Group access model

| Group state | Owner/admin | Allowlisted member | Other member |
|---|---|---|---|
| Not in `access.groups` | Admin commands only (`/addgroup`, `/allow all`, …); `/myid` | Silently ignored | Silently ignored |
| Authorised, not open | ✅ (admin) | ✅ | Silently ignored |
| Authorised + `/allow all` | ✅ (admin) | ✅ | ✅ |
| `/closeall` | ✅ (admin) | ✅ (if allowlisted) | Silently ignored |

- Admin commands (`/admin`, `/allow`, `/ban`, `/addgroup`, …) are always
  owner/admin-only.
- Document commands (`/quote`, `/invoice`, `/receipt`) are owner/admin-only.
- Natural-language accounting questions from allowed group members go to the
  accounting agent.
- Unauthorised groups are swallowed by the router; they do not reach Claude.

---

## 5. Current live state

- WhatsApp bridge `test01`: connected, healthy.
- ACL: `groups` / `groupOpen` in access.json.
- Bridge `bin/bridge`: running with the router.
- Access file: `~/.claudecode-accounting/accounting/access.json` (mode `0600`); currently no
  groups authorised until you send `/addgroup` in a group.

---

## 6. Troubleshooting

- `/myid` gets no response in a group:
  - Confirm the bot is actually in the group.
  - Check `./bin/wa channels status --json` — WhatsApp must be
    `connected`, `healthState: healthy`.
  - If group messages still do not arrive, check the group JID in
    `~/.claudecode-accounting/accounting/access.json` (`groups`) and
    `~/.claudecode-accounting/logs/bridge.log`.
- `/addgroup` says “此指令只在群組內使用”:
  - The group chat id is missing; send `/myid` in the group and check `Chat`.
- Owner commands are treated as non-admin:
  - The bridge resolves LID senders per message; restart the bridge after
    credentials change.
- PDF not received:
  - Check `~/.claudecode-accounting/accounting/receipt-hook.log`.
  - Confirm `./bin/wa message send --media` works; the bridge only allows media
    under `~/.claudecode-accounting/media/outbound/` (the router copies there).
