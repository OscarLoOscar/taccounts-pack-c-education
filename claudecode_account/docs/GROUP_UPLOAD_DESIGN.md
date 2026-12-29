# Group Upload / Filing Design

> ITE = 我哋（openclaw_account）  
> 會計 = 合作會計 party，有 admin access  
> A / B / C / D = 會計 嘅客戶公司，每間一個 WhatsApp group  
> A / B / C / D 冇 admin right

## 目錄

1. [目標與原則](#1-目標與原則)
2. [建議架構](#2-建議架構)
3. [Group Mapping](#3-group-mapping)
4. [DB Schema](#4-db-schema)
5. [Command Parser](#5-command-parser)
6. [Upload / Filing Workflow](#6-upload--filing-workflow)
7. [Duplicate Detection](#7-duplicate-detection)
8. [Dropbox Routing](#8-dropbox-routing)
9. [Permissions](#9-permissions)
10. [Status Machine](#10-status-machine)
11. [MVP 實作順序](#11-mvp-實作順序)
12. [要確認嘅問題](#12-要確認嘅問題)

---

# 1. 目標與原則

## 目標

- A upload 一張或多張過數單去「A + 會計」group
- Bot 直接處理 group 內原圖，**會計 唔需要 resend**
- Bot 出 batch card，會計 一次過 `/file`
- OCR + 分類 + Dropbox filing
- 同一張圖再 upload／forward 唔會 double
- A 只可以 upload，唔可以 file／skip／改分類
- 會計 可以跨 A/B/C/D 管理
- 每間公司資料隔離

## 原則

1. **Group-native**：圖片喺 group 入面處理，唔需要轉發。
2. **Batch approval**：多張圖用一個 batch card，唔好逐張問。
3. **Dedup first**：先 dedup，再 OCR／file。
4. **File ≠ Confirm**：
   - `/file` = archive + classify + Dropbox
   - `/confirm` = accounting posting
5. **Group → company binding**：每個 group 只對應一間公司。
6. **Admin scope**：
   - ITE = super admin
   - 會計 = global admin
   - A/B/C/D = uploader only

---

# 2. 建議架構

```
WhatsApp group (A + 會計 + bot)
        │
        ▼
Group binding: group_jid → company A
        │
        ▼
upload_batches / upload_items (company A DB)
        │
        ├─ OCR
        ├─ dedup (SHA / pHash / OCR fingerprint)
        ├─ batch card
        └─ 會計 /file
                │
                ▼
        Dropbox /Companies/A/<type>/YYYY/MM/
```

### 建議：A / B / C / D = 獨立 tenant company

推薦每間客戶公司有自己的 `companies/<CODE>/accounting.db`：

```text
companies/A/accounting.db
companies/B/accounting.db
companies/C/accounting.db
companies/D/accounting.db
```

原因：

- 會計資料完全隔離
- 每間公司可以有自己 chart of accounts、invoices、receipts
- Group A 唔可能見到 B 嘅資料
- Dropbox 可以按 `/Companies/A` 分開

如果 A/B/C/D 只係 ITE 同一間公司下面嘅 customer party，咁「每間公司一個 group」嘅 isolation 會較弱，唔建議。

---

# 3. Group Mapping

## 3.1 資料流

Inbound WhatsApp message：

1. 取 `group_jid`
2. Query `group_bindings`
3. 找 `company_id` / company code
4. 開對應 company DB
5. 檢查 sender role
6. Route command / upload

未綁定 group：

- 只准許 會計/ITE 執行 `/group bind <COMPANY_CODE>`
- 其他 command 回：
  ```text
  此群組未綁定公司，請 會計 admin 打 /group bind <CODE>
  ```

## 3.2 Group binding command

```text
/group bind A "A + 會計"
/group info
/group unbind
```

- `/group bind`：會計 admin / ITE only
- `/group info`：會計 / ITE
- A 不可以 bind / unbind

---

# 4. DB Schema

## 4.1 Platform DB migration

File: `src/db/migrations/platform/003_group_bindings.sql`

### `group_bindings`

```sql
CREATE TABLE IF NOT EXISTS group_bindings (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL DEFAULT 'whatsapp'
    CHECK (channel IN ('whatsapp')),
  account_id TEXT NOT NULL,
  group_jid TEXT NOT NULL,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  label TEXT,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'paused', 'disabled')),
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (channel, account_id, group_jid)
);

CREATE INDEX IF NOT EXISTS idx_group_bindings_company
  ON group_bindings(company_id, status);
```

### `group_roles`

```sql
CREATE TABLE IF NOT EXISTS group_roles (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL DEFAULT 'whatsapp'
    CHECK (channel IN ('whatsapp')),
  account_id TEXT NOT NULL,
  group_jid TEXT NOT NULL DEFAULT '',
  external_id TEXT NOT NULL,
  phone_e164 TEXT,
  display_name TEXT,
  role TEXT NOT NULL CHECK (role IN (
    'we_super_admin',
    'they_admin',
    'client_user',
    'viewer'
  )),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'disabled')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (channel, account_id, group_jid, external_id)
);

CREATE INDEX IF NOT EXISTS idx_group_roles_lookup
  ON group_roles(channel, account_id, group_jid, external_id, status);
```

### Role scope

| role | group_jid | 用途 |
|---|---|---|
| `we_super_admin` | `''` | ITE owner，全部公司 |
| `they_admin` | `''` | 會計 global admin，全部 group |
| `client_user` | A group JID | A 只可以在 A group upload |
| `viewer` | A group JID | 只讀 |

- `group_jid = ''` = global role
- `external_id` = normalized phone / LID
- `phone_e164` = display/normalization
- 現有 `access.json` owner/admin 仍然可以作為 fallback

## 4.2 Company DB migration

File: `src/db/migrations/company/010_upload_intake.sql`

### `upload_batches`

```sql
CREATE TABLE IF NOT EXISTS upload_batches (
  id TEXT PRIMARY KEY,
  group_jid TEXT NOT NULL,
  account_id TEXT NOT NULL,
  uploader_external_id TEXT NOT NULL,
  uploader_phone TEXT,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN (
      'open',
      'awaiting_review',
      'partially_filed',
      'filed',
      'skipped',
      'expired'
    )),
  source_message_ids TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT,
  filed_by TEXT,
  filed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_upload_batches_group
  ON upload_batches(group_jid, status, created_at);
```

### `upload_items`

```sql
CREATE TABLE IF NOT EXISTS upload_items (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES upload_batches(id) ON DELETE CASCADE,
  sequence_no INTEGER NOT NULL CHECK (sequence_no > 0),
  group_jid TEXT NOT NULL,
  account_id TEXT NOT NULL,

  source_message_id TEXT NOT NULL,
  source_media_id TEXT,
  uploader_external_id TEXT NOT NULL,
  uploader_phone TEXT,

  original_filename TEXT,
  mime_type TEXT,
  size_bytes INTEGER,

  sha256 TEXT NOT NULL,
  phash TEXT,
  ocr_fingerprint TEXT,

  document_id TEXT REFERENCES documents(id),
  receipt_ingest_id TEXT REFERENCES receipt_ingests(id),

  file_type TEXT CHECK (file_type IN (
    'receipt',
    'invoice',
    'quotation',
    'bill',
    'statement',
    'other'
  )),
  status TEXT NOT NULL DEFAULT 'received'
    CHECK (status IN (
      'received',
      'ocr_pending',
      'needs_review',
      'filed',
      'skipped',
      'duplicate',
      'failed'
    )),
  confidence REAL CHECK (confidence >= 0 AND confidence <= 1),

  dropbox_path TEXT,
  duplicate_of TEXT REFERENCES upload_items(id),
  filed_by TEXT,
  filed_at TEXT,

  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,

  UNIQUE (batch_id, sequence_no),
  UNIQUE (account_id, source_message_id)
);

CREATE INDEX IF NOT EXISTS idx_upload_items_batch
  ON upload_items(batch_id, sequence_no);
CREATE INDEX IF NOT EXISTS idx_upload_items_sha
  ON upload_items(sha256);
CREATE INDEX IF NOT EXISTS idx_upload_items_fingerprint
  ON upload_items(ocr_fingerprint);
CREATE INDEX IF NOT EXISTS idx_upload_items_status
  ON upload_items(status, created_at);
CREATE INDEX IF NOT EXISTS idx_upload_items_duplicate
  ON upload_items(duplicate_of);
```

### `upload_events`（可選但建議）

```sql
CREATE TABLE IF NOT EXISTS upload_events (
  id TEXT PRIMARY KEY,
  upload_id TEXT NOT NULL REFERENCES upload_items(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN (
    'received',
    'ocr',
    'file',
    'skip',
    'duplicate',
    'link',
    'replace',
    'confirm'
  )),
  actor_external_id TEXT,
  before_json TEXT,
  after_json TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_upload_events_upload
  ON upload_events(upload_id, created_at);
```

## 4.3 為什麼 upload tables 在 company DB

- 每間公司資料隔離
- Dropbox path / documents / receipt_ingests 都係 company-scoped
- A group 只會 open A DB
- 會計 跨公司時逐間 company DB 處理

Platform DB 只放：

- group → company binding
- role / admin scope

---

# 5. Command Parser

## 5.1 Command grammar

```ebnf
file         = "/file" SP target SP type [SP "batch" SP batch_id]
skip         = "/skip" SP target [SP "batch" SP batch_id]
link         = "/link" SP item SP existing_item
replace      = "/replace" SP item SP existing_item
confirm      = "/confirm" SP item
list         = "/file list"
group_bind   = "/group" SP "bind" SP company_code [SP label]
group_info   = "/group" SP "info"
group_unbind = "/group" SP "unbind"

target       = "all" | id_list
id_list      = item ("," item)*
item         = "#" number | number | "upl_" id
type         = "receipt" | "receipts"
             | "invoice" | "invoices"
             | "quotation" | "quotations"
             | "bill" | "bills"
             | "statement" | "statements"
             | "other"
batch_id     = "ub_" id
company_code = 2-8 uppercase letters/digits
```

## 5.2 例子

```text
/file all receipts
/file 1,3 receipts
/file #2 bills
/file 2 invoices batch ub_123
/skip 2
/link 2 upl_abc123
/replace 2 upl_abc123
/confirm 1
/file list
```

## 5.3 Parser 規則

1. 先 strip leading mentions
2. 只接受 `/` 或直接 command（現有 slash-optional）
3. `#1` 同 `1` 都解讀成 batch `sequence_no`
4. `upl_...` 直接解讀成 upload item id
5. `all` = batch 內所有 `needs_review` items
6. type alias normalize：
   - 收據 → receipt
   - 發票 → invoice
   - 報價 → quotation
   - 帳單／供應商單 → bill
   - 月結單 → statement
7. 如果 group 有多過一個 open/awaiting batch：
   - 預設最新 batch
   - 如果 ambiguous，回：
     ```text
     有多個 batch，請指定：
     /file all receipts batch ub_...
     ```
8. 每次 `/file` 只處理 **current group + current company** 嘅 items
9. 已 filed / skipped / duplicate 嘅 item 再 `/file`：
   - 回 existing status，不會重複 file
10. A/client_user 打 `/file` / `/skip` / `/link`：
    - 回 permission denied

## 5.4 Batch card

```text
📥 A 上傳 3 張過數單

#1  HK$***  2026-11-25  FPS-TEST-001
#2  HK$***  2026-11-25  ref 123456
#3  OCR 唔清楚 / 金額有差異

會計 回覆：
/file all receipts
/file 1,3 receipts
/file 2 bills
/skip 2
```

- `#1` / `#2` = `sequence_no`
- Card 只出一次，唔會逐張問
- 2–3 秒 debounce，等 A 一次過 upload 多張

---

# 6. Upload / Filing Workflow

## 6.1 A upload

1. 收到 image / PDF
2. Resolve group → company
3. Check sender role = client_user / admin
4. 找 current batch：
   - same group
   - same uploader
   - status open/awaiting_review
   - created within 2 minutes
5. 如果冇，create `upload_batches`
6. Create `upload_items`
7. 保存原圖
8. OCR
9. Dedup
10. Update status `needs_review` / `duplicate` / `failed`

## 6.2 Batch card

Bot waits 2–3 秒 after last image，send card.

如果 batch 只有 1 張，card 仍然可以用：

```text
📥 A 上傳 1 張過數單
#1 ...
/file 1 receipts
```

## 6.3 會計 `/file`

1. Resolve group/company
2. Check role = they_admin / we_super_admin
3. Resolve target items
4. For each item：
   - if duplicate → link/skip，不重新上傳
   - if needs_review → classify to type
   - upload to Dropbox
   - update `documents` / `upload_items`
   - status `filed`
5. Update batch status：
   - all filed → `filed`
   - partial → `partially_filed`
6. Reply summary

## 6.4 `/confirm`

`/file` 只做 archive / OCR / Dropbox。

`/confirm` 才做 accounting：

- 建 pending payment
- 入帳
- receipt PDF
- 只限 會計 / ITE
- 需要 preview + YES 或明確 `--post`

---

# 7. Duplicate Detection

## 7.1 三層

### Level 1：SHA-256

```text
同一檔案 bytes → exact duplicate
```

### Level 2：pHash

- 64-bit perceptual hash
- Hamming distance ≤ 5/64 視為 possible duplicate
- 處理：
  - WhatsApp recompress
  - forward
  - screenshot 再 upload

### Level 3：OCR fingerprint

Normalize：

```text
bank_ref + payment_date + amount_cents + payer + payee
```

再 SHA-256。

如果 fingerprint 相同 → duplicate。

## 7.2 Duplicate card

```text
⚠️ 可能重複

#2 同已 filed 文件相似：
- 已 file: /Companies/A/receipts/2026/11/...
- 原 upload: 2026-11-25 10:15 by A

回覆：
/link 2 upl_existing
/replace 2 upl_existing
/skip 2
```

Default：唔會自動再 file。

## 7.3 不重複 Dropbox

- Dropbox filename 包含 short hash：
  ```text
  2026-11-25_HKD3000_FPS-TEST-001_ab12cd.jpg
  ```
- 如果 target path 已存在：
  - 比對 SHA
  - 相同 → 只更新 DB link
  - 不同 → add suffix `-2`

---

# 8. Dropbox Routing

## 8.1 Folder mapping

| file_type | folder |
|---|---|
| receipt | `receipts` |
| invoice | `invoices` |
| quotation | `quotations` |
| bill | `bills` |
| statement | `statements` |
| other | `other` |

## 8.2 Path

```text
/Companies/<COMPANY_CODE>/<folder>/<YYYY>/<MM>/<filename>
```

Example：

```text
/Companies/A/receipts/2026/11/2026-11-25_HKD3000_FPS-TEST-001_ab12cd.jpg
/Companies/A/invoices/2026/11/...
```

## 8.3 Raw inbox

```text
/Companies/<COMPANY_CODE>/inbox/<sha-prefix>-<original-filename>
```

保留原圖；filing 時 copy/move 去 classification folder。

---

# 9. Permissions

| Action | ITE | 會計 | A/B/C/D |
|---|---|---|---|
| Upload image | ✅ | ✅ | ✅ |
| View own group status | ✅ | ✅ | ✅ |
| `/file` | ✅ | ✅ | ❌ |
| `/skip` | ✅ | ✅ | ❌ |
| `/link` / `/replace` | ✅ | ✅ | ❌ |
| `/confirm` accounting | ✅ | ✅ | ❌ |
| `/group bind` | ✅ | ✅ | ❌ |
| `/tree` | ✅ | ✅ | ❌ |
| `/company` switch | ✅ | ✅ | ❌ |
| Cross A/B/C/D | ✅ | ✅ | ❌ |

---

# 10. Status Machine

## Upload item

```text
received
   ↓
ocr_pending
   ↓
needs_review ──→ duplicate
   ↓                ↓
filed            linked/skipped
   ↓
confirmed (optional accounting)
```

Other states：

- `skipped`
- `failed`

## Batch

```text
open
  ↓
awaiting_review
  ├─ partially_filed
  ├─ filed
  ├─ skipped
  └─ expired
```

---

# 11. MVP 實作順序

## Phase 1：Group mapping

- platform migration `003_group_bindings.sql`
- `/group bind` / `/group info`
- group → company resolver

## Phase 2：Upload intake

- company migration `010_upload_intake.sql`
- allow non-owner group uploads for client_user
- batch debounce 2–3s
- batch card
- upload item status

## Phase 3：Filing

- `/file` / `/skip`
- Dropbox routing
- `/file list`
- permission checks

## Phase 4：Dedup

- SHA-256
- pHash
- OCR fingerprint
- duplicate card + `/link` / `/replace`

## Phase 5：Accounting confirm

- `/confirm`
- receipt_ingest integration
- preview + YES
- receipt PDF

---

# 12. 要確認嘅問題

1. **A/B/C/D 係獨立 tenant company，定係 ITE 下面嘅 customer party？**
   - 建議：獨立 tenant company。

2. **`/file` 只係 archive，還是要同步建 pending payment？**
   - 建議：`/file` 只 archive；`/confirm` 才入帳。

3. **會計 係 global admin，定係每個 group 分開 admin？**
   - 建議：會計 global admin；A/B/C/D 只 uploader。

4. **Batch window 幾長？**
   - 建議：同一 uploader 2–3 秒內多張圖 = 一個 batch；最長 10 分鐘。

5. **A 可唔可以睇 filing status / Dropbox path？**
   - 建議：可以睇 status，但唔顯示 absolute Dropbox path。

6. **File type 仲有冇其他？**
   - 建議先支援：receipt / invoice / quotation / bill / statement / other。

7. **Duplicate pHash threshold？**
   - 建議：Hamming distance ≤ 5/64；超過就當新圖，但顯示 possible duplicate。

---

**呢份係 design，未改 code。**  
確認以上 7 點後，可以按 MVP Phase 1 → 5 開始實作。
