# 政行助手 — Phase 4 Report (Dropbox API)

- Date: 2026-11-23
- Status: Complete
- Company: `TEST01` / `openclaw_account`
- Dropbox account: Tech Inno `<info@example.com>`
- Dropbox root: `/companies/TEST01` (App Folder, API root `/`)

---

## Target

Connect Dropbox securely and make documents survive on Dropbox:

1. OAuth / refresh-token connection per company
2. Encrypted refresh-token storage
3. Upload, move, list, delete
4. Sync generated PDFs to the correct company folder
5. Encrypted SQLite backup → Dropbox + local
6. Restore backup + SQLite `integrity_check`
7. Content/path safety and retry handling

---

## Process

### Credentials

The `.env` file contained two credential shapes:

| Variable | Finding |
|---|---|
| `DROPBOX_APP_KEY` (64 hex) | Not a Dropbox API app key; ignored |
| `DROPBOX_APP_SECRET` (40 hex) | Not the matching secret; ignored |
| `DROPBOX_CLIENT_ID` (15 alnum) | Correct Dropbox client ID |
| `DROPBOX_REFRESH_TOKEN` (64 alnum) | Correct refresh token |
| `DROPBOX_REDIRECT_URI` | `http://127.0.0.1:53682/dropbox/callback` |
| `DROPBOX_TEST_ROOT` | `/` (App Folder app) |

Live test:

- With `DROPBOX_APP_SECRET`: `400 invalid_client`
- With `DROPBOX_CLIENT_ID` + `DROPBOX_REFRESH_TOKEN` and **no client secret**: `200` + access token

Conclusion: this app is a PKCE/public client. The implementation now prefers:

```
DROPBOX_CLIENT_ID + DROPBOX_REFRESH_TOKEN
```

and ignores the unrelated `DROPBOX_APP_KEY` / `DROPBOX_APP_SECRET` when `DROPBOX_CLIENT_ID` is present.

---

## Credential anatomy（廣東話）

### 每條 key 實際長度

| `.env` 變數 | 實際長度 / 格式 | 啱唔啱 | 佢係咩 |
|---|---|---|---|
| `DROPBOX_CLIENT_ID` | **15 字 alphanumeric** | ✅ 正確 | Dropbox **App key**（又叫 client ID） |
| `DROPBOX_REFRESH_TOKEN` | **64 字 alphanumeric** | ✅ 正確 | Dropbox **refresh token**（長期，用嚟換 access token） |
| `DROPBOX_APP_KEY` | **64 字 hex** | ❌ 唔係 App key | 似係另一個 token/secret，唔係 Dropbox App key |
| `DROPBOX_APP_SECRET` | **40 字 hex** | ❌ 唔係 App secret | 唔匹配呢個 client ID；PKCE app 根本唔需要 secret |
| `LOBSTER_SECRET_KEY` | **44 字 base64**（32 bytes） | ✅ 自動生成 | **我哋自己嘅加密 key**，唔係 Dropbox key |

> Dropbox App key / client ID 通常係 **約 15 字 alphanumeric**。
> App secret（confidential app 才有）通常都係 **約 15 字 alphanumeric**。
> Refresh token 通常係 **長字串（你嘅係 64 字）**。
> App Console 嘅「Generate access token」係 **短效 access token**，唔係 refresh token。

### 點樣搵每條 key

1. 去 https://www.dropbox.com/developers/apps
2. 揀你個 app
3. **Settings** tab：
   - **App key** = 15 字 alphanumeric → 放入 `DROPBOX_CLIENT_ID`
   - **App secret**（按 Show）= confidential app 用；PKCE public client **唔需要**
4. **OAuth 2** tab：
   - Redirect URIs 要加：
     ```
     http://127.0.0.1:53682/dropbox/callback
     ```
5. **Permissions** tab（Scopes）：
   - `account_info.read`
   - `files.content.read`
   - `files.content.write`
   - `files.metadata.read`
   - `files.metadata.write`
6. **Refresh token**：
   - **App Console 唔會顯示**。
   - 你係跟 tutorial 用 OAuth authorization code exchange（`token_access_type=offline`）攞返嚟。
   - 如果要新嘅 refresh token：
     - 暫時移除 `.env` 嘅 `DROPBOX_REFRESH_TOKEN`，再跑 `acc dropbox connect --company TEST01`，用 browser OAuth 重新攞；或
     - 用返你個 tutorial 嘅 token generator。
   - **唔好**將 App Console 嘅「Generate access token」當 refresh token；佢幾個鐘就過期。

### Expected vs Actual

| 我一開始以為（Expected） | 你實際跟 tutorial 做（Actual） |
|---|---|
| `DROPBOX_APP_KEY`（15 字）+ `DROPBOX_APP_SECRET`（15 字） | `DROPBOX_CLIENT_ID`（15 字）+ `DROPBOX_REFRESH_TOKEN`（64 字） |
| 要開 browser 做 OAuth | 已經有 refresh token，可以直接 import，唔使 browser |
| 要 client secret | PKCE public client，**唔需要 secret** |
| `DROPBOX_APP_KEY` 就係 App key | 真正 App key 係 `DROPBOX_CLIENT_ID`；`DROPBOX_APP_KEY` 係錯嘅 64 hex 值 |

### Code 點樣揀 credential（唔會亂 mix）

```text
1. 如果有 DROPBOX_CLIENT_ID：
   → 用 DROPBOX_CLIENT_ID + DROPBOX_REFRESH_TOKEN
   → 唔用 DROPBOX_APP_SECRET（PKCE public client）
2. 如果冇 DROPBOX_CLIENT_ID：
   → 用 DROPBOX_APP_KEY + DROPBOX_APP_SECRET / DROPBOX_CLIENT_SECRET
   → 行 browser OAuth
```

所以第一次用 64 hex `DROPBOX_APP_KEY` 做 client_id，Dropbox 就出：

```
Invalid client_id: "a2db...95b7"
```

因為佢根本唔係 App key。

### 實際 connection timeline

1. 第一次 OAuth 用咗 `DROPBOX_APP_KEY`（64 hex）→ Dropbox `Invalid client_id`
2. 有個 browser probe 撞咗 callback 但冇 state → 我修正 handler，忽略呢類請求
3. 我用 `DROPBOX_CLIENT_ID` + `DROPBOX_REFRESH_TOKEN` 直接 test token endpoint：
   - 加 secret → `400 invalid_client`
   - 唔加 secret → `200` 成功
4. Code 改為優先 `CLIENT_ID + REFRESH_TOKEN`，並支援 direct import（唔開 browser）
5. `acc dropbox connect` 成功：
   - Account: Tech Inno `<info@example.com>`
   - Root: `/companies/TEST01`
6. `status --verify`、`test`、`sync`、`backup`、`restore` 全部通過

### Code

```
src/dropbox/
├── config.ts       # credential precedence (PKCE vs confidential app)
├── client.ts       # Dropbox HTTP client: upload/move/list/delete/download
├── connection.ts   # per-company encrypted connection
├── oauth.ts        # PKCE OAuth + refresh-token import
├── paths.ts        # path normalisation, company root, traversal guards
└── sync.ts         # PDF sync, encrypted backup, restore, test
src/cli/dropbox.ts  # acc dropbox ...
src/lib/crypto.ts   # AES-256-GCM string/buffer encryption
src/lib/env-file.ts # safe .env upsert, 0600 permissions
```

Security:

- Refresh token encrypted with AES-256-GCM in `dropbox_connections`.
- `LOBSTER_SECRET_KEY` auto-generated in `.env` (0600).
- OAuth uses PKCE + state; callback ignores browser probes and stale states.
- Path traversal rejected; company code validated.
- Tokens never printed.
- `.env` permissions tightened to `0600`.

Reliability:

- 429/5xx retry with `Retry-After` and exponential backoff.
- Parent folders created automatically (`ensureFolder`).
- Upload `mode=add` by default; generated PDFs use `overwrite`.
- Sync updates `documents.dropbox_path` and `dropbox_rev`.

### Commands

```text
acc dropbox connect
acc dropbox status [--verify]
acc dropbox test
acc dropbox upload
acc dropbox list
acc dropbox move
acc dropbox sync
acc dropbox backup
acc dropbox backups
acc dropbox restore
acc dropbox disconnect
```

---

## Real test results

### Connection

```text
Dropbox connected for TEST01
  Account: Tech Inno <info@example.com>
  Account ID: dbid:AACgBz9hUJynnlN6z15ZsS0Mp9Ob7do1eFg
  Root: /companies/TEST01
```

`dropbox status --verify`:

```text
Connection: active
Verified: Tech Inno <info@example.com>
```

### Upload/delete

```text
Dropbox test OK: /companies/TEST01/inbox/dropbox-test-1795421075632.txt
  rev: 01660ed0be034d60000000348ee03a1
  size: 57 bytes
```

### Document sync

Created test data inside `TEST01`:

- Quote `202011230101` (HKD 100, accepted)
- Invoice `INV-20201124-01`
- Receipt `RCT-20201125-01`

`dropbox sync`:

```text
Uploaded: 3
Skipped:  0
```

Dropbox folders verified:

```text
/companies/TEST01/quotations/202011230101/TEST01-202011230101.pdf
/companies/TEST01/invoices/INV-20201124-01/TEST01_INV-20201124-01.pdf
/companies/TEST01/receipts/RCT-20201125-01/TEST01_RCT-20201125-01.pdf
```

SQLite `documents` rows all have `dropbox_path` + `dropbox_rev`.

### Backup

```text
Backup uploaded: /backups/TEST01/2026-11-23T08-05-15-080Z.db.enc
  size: 299041 bytes
  sha256: c419317003b8f5cc879c88cb130ccf830d2a5f778d99b616d5254d0ce5441bcc
```

Second backup also wrote a local encrypted copy:

```text
Local copy: companies/TEST01/backups/2026-11-23T08-07-06-890Z.db.enc
```

### Restore

```text
Restored: /tmp/lobster-restored.db
  size: 299008 bytes
  integrity_check: ok
```

Restored DB contents:

| Table | Rows |
|---|---:|
| accounts | 25 |
| parties | 1 |
| quotations | 1 |
| invoices | 1 |
| payments | 1 |
| journal_entries | 2 |
| documents | 3 |

### Upload + move

```text
Uploaded: /companies/TEST01/inbox/manual-test.pdf
Moved:    /companies/TEST01/inbox/manual-test-moved.pdf
```

### Tests

```text
npm test        → 22 tests, 22 pass
npm run typecheck → clean
```

---

## Result

Phase 4 acceptance met:

- [x] Dropbox connected per company
- [x] Refresh token encrypted at rest
- [x] Upload / move / list / delete
- [x] Generated PDFs synced to company folders
- [x] Encrypted backup to Dropbox + local copy
- [x] Restore + `integrity_check: ok`
- [x] Path traversal / token leakage guards
- [x] 429/5xx retry
- [x] Real live test against Dropbox

---

## Notes / follow-ups

1. `.env` still contains legacy `DROPBOX_APP_KEY` / `DROPBOX_APP_SECRET`. They are ignored while `DROPBOX_CLIENT_ID` is set; can be removed later.
2. App Folder mode uses API root `/`; if a Full Dropbox app is used, set `DROPBOX_TEST_ROOT=/Apps/LobsterAccounting-Test`.
3. `dropbox sync` currently uploads generated PDFs. HTML/JSON snapshots stay local; can be added later.
4. Backups are encrypted with `LOBSTER_SECRET_KEY`. If that key is lost, backups cannot be decrypted. Store it securely.
5. No Dropbox webhook/realtime sync; sync is explicit/CLI-driven.
6. Next phase: Phase 5 — OpenClaw skill + WhatsApp account/company mapping.
