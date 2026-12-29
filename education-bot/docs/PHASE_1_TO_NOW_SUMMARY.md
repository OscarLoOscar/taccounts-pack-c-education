# 政行助手 — Phase 1 到現在（Before / After + UML）

> **Historical (2026-11-28):** this summary predates the OpenClaw → Claude Code
> migration. Current architecture, tests, and cutover are in
> `docs/CLAUDECODE_MIGRATION.md` and `docs/PROJECT_STATUS.md`.
>
> 最後更新：2026-11-26  
> 現況：**Phase 1–8 Track A 完成；Phase 8.5–11 為近期追加工作**  
> 測試：**83 / 83 pass**  
> Typecheck：clean  
> Active company：`TEST01` / `openclaw_account`（company no `000`）

---

## 0. 閱讀說明

- **Phase 1–8**：沿用 `docs/PROJECT_STATUS.md` 原有編號。
- **Phase 8.5–11**：係 2026-11-25 / 26 嘅追加工作，之前未正式編號；本文用 provisional phase label 方便追蹤。
- 每個 phase 都有：
  - **Before**：做之前嘅狀態 / 問題
  - **After**：做完之後嘅狀態
  - **Key changes**
  - **Verification**
- UML 用 Mermaid；GitHub / VS Code / Obsidian 可直接 render。

---

## 1. Phase timeline

| Phase | 主題 | Before → After 一句總結 | 狀態 |
|---|---|---|---|
| 1 | Foundation / Schema | 冇系統 → 多公司 SQLite + migration + CLI 骨架 | ✅ |
| 2 | Accounting Core | 只有 schema → quote/invoice/bill/payment/journal/AR/AP/opening/report | ✅ |
| 3 | HTML → PDF | 只有 data → Quotation / Invoice / Receipt / Credit Note PDF + audit | ✅ |
| 4 | Dropbox API | 手動檔案 → OAuth、upload/move/sync、encrypted backup/restore | ✅ |
| 5 | OpenClaw + WhatsApp | 只有 CLI → WhatsApp 1:1 bot + accounting skill + security hardening | ✅ |
| 6 | OCR Receipt Ingest | 手動入數 → 相片 OCR → match → pending → YES → posted | ✅ |
| 6.5 | WhatsApp Command Router | 只處理文件 → company / reminders / ACL / help router | ✅ |
| 7 | Management Accounting | 基本 AR/AP → credit note、void、month-end、P&L、BS、bank CSV | ✅ |
| 7.5 | AP Lane | 收入 lane 為主 → 支出單科目、分類規則、supplier bill lane | ✅ |
| 8 | Track A — Accounting completion | Phase 7 gaps → bill PDF、CN lifecycle、year-end、bank fuzzy、opening CSV | ✅ implemented / awaiting approval |
| 8.5 | Quote-version invoice replacement | 只可出一個 invoice → 指定 quote version、preview + YES、auto void / credit note | ✅ |
| 9 | 15-digit numbering + group onboarding | 12-digit quote、跨公司 collision、group 冇公司名 → 15-digit + 公司號 + onboarding prompt | ✅ |
| 10 | Group upload / filing / roles | 只有 owner DM receipt → group binding、client_user/they_admin、batch、`/file`、`/confirm`、dedup | ✅ |
| 11 | Shared service Dropbox + auto-archive | 每公司 Dropbox / generated docs 只 local → 政行助手/BOT 單一 service Dropbox + 所有文件自動上傳 | ✅ |

---

## 2. 整體架構 UML

### 2.1 Component-style diagram

```mermaid
flowchart LR
  WA[WhatsApp group<br/>政行助手 + BOT + Client] --> OC[OpenClaw Gateway]
  OC --> PL[openclaw-plugin-receipt]
  PL --> ACC[acc CLI]
  ACC --> PDB[(platform.db)]
  ACC --> CDB[(companies/<CODE>/accounting.db)]
  ACC --> OCR[OCR pipeline<br/>qwen3-vl + Tesseract + gpt-oss]
  ACC --> PDF[HTML → PDF<br/>Playwright]
  ACC --> DROP[政行助手/BOT shared Dropbox]
  DROP --> FOLDERS["/companies/CODE/..."]
  PL --> OC
```

### 2.2 Core domain class diagram

```mermaid
classDiagram
  class Company {
    id
    code
    company_no
    legal_name
  }
  class GroupBinding {
    group_jid
    account_id
    company_id
    onboarding_prompted_at
    onboarding_completed_at
  }
  class GroupRole {
    account_id
    group_jid
    external_id
    role
  }
  class UploadBatch {
    id
    group_jid
    uploader_external_id
    status
  }
  class UploadItem {
    id
    sequence_no
    sha256
    phash
    ocr_fingerprint
    status
    file_type
    payment_id
    document_id
    dropbox_path
    duplicate_of
  }
  class QuoteCase
  class Quotation {
    number
    version
    status
  }
  class Invoice {
    number
    total_cents
    paid_cents
    credited_cents
    status
  }
  class Payment {
    number
    direction
    amount_cents
    status
  }
  class PaymentAllocation
  class Document
  class ReceiptOcr

  Company "1" --> "0..*" GroupBinding : binds
  GroupBinding --> Company
  GroupRole --> Company : optional/global
  UploadBatch "1" --> "0..*" UploadItem
  UploadItem --> Document : original/OCR
  UploadItem --> Payment : confirms
  Payment "1" --> "0..*" PaymentAllocation
  Invoice "1" --> "0..*" PaymentAllocation
  QuoteCase "1" --> "0..*" Quotation
  Quotation "1" --> "0..1" Invoice
  UploadItem --> ReceiptOcr : extracted
```

---

## 3. Phase-by-phase Before / After

## Phase 1 — Foundation / Schema

### Before

- 冇 project、冇 database、冇 CLI。
- 金錢格式、公司 isolation、migration 方式未定。

### After

- TypeScript + Node 26.13.1 project skeleton。
- `platform.db`：
  - users、companies、company_users、company_channels、dropbox_connections、platform_audit。
- 每公司 `accounting.db`：
  - accounts、parties、quote_cases、quotations、quote_items、invoices、invoice_items、bills、bill_items、payments、payment_allocations、journal_entries、journal_lines、documents、opening_balances、opening_items、month_closings、sequences、audit_log。
- WAL、foreign_keys、busy_timeout、synchronous。
- Integer HKD cents。
- 25 個 HK SME default accounts。
- `TEST01` / `openclaw_account`。
- CLI：`doctor`、`init`、`migrate`、`company create/list`、`accounts list`。
- Phase 1 tests：7/7。

### UML — deployment

```mermaid
flowchart TB
  ACC[acc CLI] --> P[(platform/platform.db)]
  ACC --> C[(companies/TEST01/accounting.db)]
  P --> P1[users / companies / company_users]
  P --> P2[company_channels / dropbox_connections]
  C --> C1[accounts / parties]
  C --> C2[quotes / invoices / bills / payments]
  C --> C3[journal / documents / opening / closings]
```

---

## Phase 2 — Accounting Core + CLI

### Before

- 只有 schema；冇 quote version、invoice posting、payment allocation、journal。
- 冇 AR/AP、opening、report。

### After

- Quote：
  - `YYYYMMDD + case(2) + version(2)`（當時 12 位）
  - revise 保留舊版 `superseded`
  - accept 鎖定 case，記 `accepted_number`
- Invoice：
  - `INV-YYYYMMDD-##`
  - Dr AR / Cr Revenue
- Supplier Bill：
  - `BILL-YYYYMMDD-##`
  - Dr Expense / Cr AP
- Payment：
  - `RCT-YYYYMMDD-##` / `PAY-YYYYMMDD-##`
  - pending → confirm
  - partial allocation
- Journal：
  - Dr = Cr enforcement
  - posted immutable
  - reversal
- Opening balances：
  - TB + AR/AP
  - 差額入 3900 Opening Balance Equity
- Reports：
  - Trial Balance、Cash Book、General Journal、AR/AP Aging
- CLI：quote / invoice / bill / payment / journal / opening / report。

### UML — quote → invoice → payment

```mermaid
sequenceDiagram
  participant U as User
  participant Q as QuoteService
  participant I as InvoiceService
  participant P as PaymentService
  participant J as Journal
  participant DB as accounting.db

  U->>Q: create quote v01
  Q->>DB: quote_case + quotation
  U->>Q: revise v02
  Q->>DB: v01 superseded + v02
  U->>Q: accept v02
  Q->>DB: accepted_number
  U->>I: issue invoice
  I->>DB: invoice
  I->>J: Dr AR / Cr Revenue
  U->>P: record payment
  P->>DB: payment + allocation
  P->>J: Dr Bank / Cr AR
```

---

## Phase 3 — HTML → PDF

### Before

- 只有 DB data / CLI output；冇正式 PDF。
- 冇中文排版、watermark、document audit。

### After

- Quotation / Invoice / Receipt / Credit Note templates。
- A4、PingFang TC / Noto Sans TC。
- Watermark：`SUPERSEDED` / `ACCEPTED` / `PAID`。
- 每份文件同時存：
  - PDF
  - HTML
  - JSON
  - SHA-256
- `documents` audit row。
- `acc pdf quote/invoice/receipt/credit-note`。
- samples：`samples/phase3/*.pdf`。

### UML — PDF generation

```mermaid
sequenceDiagram
  participant CLI as acc pdf
  participant S as DocumentService
  participant DB as accounting.db
  participant H as HTML template
  participant R as Playwright
  participant FS as local exports

  CLI->>S: render document
  S->>DB: load data
  S->>H: build HTML
  H->>R: print A4 PDF
  R->>FS: .pdf / .html / .json
  S->>DB: documents + SHA-256
```

---

## Phase 4 — Dropbox API

### Before

- 文件只在本機。
- Backup 只靠手動 copy。
- 冇 OAuth / token 管理。

### After

- OAuth PKCE。
- Refresh token 加密儲存。
- **Per-company connection**。
- upload / move / list / delete。
- content hash dedupe。
- 生成 PDF 可 sync。
- Encrypted backup / restore：
  - SQLite `.backup`
  - AES-256-GCM
  - Dropbox `/backups/<company>/`
- Path traversal / token leakage guard。
- 429/5xx retry。

### Before / After — connection model

```mermaid
flowchart TB
  subgraph Before["Before Phase 4"]
    A1[Company A files] --> L1[local only]
    B1[Company B files] --> L2[local only]
  end
  subgraph After["After Phase 4"]
    A2[Company A] --> D1[A Dropbox /companies/A]
    B2[Company B] --> D2[B Dropbox /companies/B]
  end
```

> Phase 11 再改為一個 政行助手/BOT service Dropbox；見 Phase 11。

---

## Phase 5 — OpenClaw + WhatsApp

### Before

- 只有 terminal CLI。
- 冇 WhatsApp channel、冇 agent skill、冇 ACL。

### After

- OpenClaw 2026.11.7 + Node 24.22.1。
- Local-only gateway `127.0.0.1:18789`。
- Ollama：
  - `gpt-oss:120b`
  - `qwen3-vl:8b-instruct`
- WhatsApp `test01` / `+15550009005`。
- DM pairing、group allowlist。
- Accounting skill + `bin/acc` wrapper。
- Security：
  - minimal tools
  - exec/read/ask_user
  - deny web/browser/plugins
  - elevated=false
  - workspaceOnly
  - loopback only

### UML — request path

```mermaid
sequenceDiagram
  participant WA as WhatsApp user
  participant OC as OpenClaw Gateway
  participant AG as Agent test01
  participant SK as accounting skill
  participant ACC as acc CLI
  participant DB as SQLite

  WA->>OC: WhatsApp message
  OC->>AG: dispatch
  AG->>SK: invoke accounting skill
  SK->>ACC: acc command
  ACC->>DB: read/write
  ACC-->>SK: result
  SK-->>OC: reply
  OC-->>WA: WhatsApp reply
```

---

## Phase 6 — OCR Receipt Ingest

### Before

- 人手睇單、人手入 payment。
- 冇 image hook、冇 OCR audit。

### After

- `qwen3-vl` vision → Tesseract cross-check → `gpt-oss` structure → Zod。
- SHA-256 duplicate。
- Match invoice / quote number + amount/date/payer fuzzy。
- 不 auto-post；必須 YES。
- 確認後：
  - Dropbox move/rename
  - OCR JSON sidecar
  - payment + journal
  - receipt PDF
  - audit
- Auto image hook 實測約 21.7s。
- Late YES fallback；多個 pending 用 `YES <ingest-id>`。

### UML — receipt ingest / YES

```mermaid
sequenceDiagram
  participant U as WhatsApp user
  participant P as Plugin
  participant O as OCR
  participant A as acc CLI
  participant DB as accounting.db
  participant D as Dropbox

  U->>P: send receipt image
  P->>A: receipt ingest --latest
  A->>O: vision + tesseract + structure
  A->>DB: receipt_ingest + OCR JSON
  A->>DB: match invoice/quote
  A-->>P: pending / needs_review
  P-->>U: OCR summary + YES
  U->>P: YES
  P->>A: receipt confirm
  A->>DB: payment + journal
  A->>D: original + OCR sidecar
  A->>DB: receipt PDF/document
  P-->>U: confirmed summary
```

---

## Phase 6.5 — WhatsApp Command Router

### Before

- 大部份 message 靠 agent 自然語言判斷。
- 冇統一 company / reminder / ACL command。

### After

- Active company file `data/active-company.json`（0600）。
- `/company` commands。
- `/myid`、custom `/help`。
- Reminders：
  - one-off / daily / weekly / monthly
  - HKT
  - list / delete / edit
  - 30s scheduler
  - 5 min retry
- ACL：
  - `~/.openclaw/accounting/access.json`（0600）
  - owner immutable
  - DM gate / group gate
  - admin commands
- 43/43 tests（當時）。

### UML — command routing

```mermaid
flowchart LR
  M[Inbound message] --> G{before_dispatch}
  G -->|slash / natural command| R[Command Router]
  R --> C[/company]
  R --> REM[/remind]
  R --> ACL[admin / ACL]
  R --> DOC[/quote /invoice /receipt]
  G -->|not handled| AG[Agent]
  AG --> SK[Accounting skill]
```

---

## Phase 7 — Management Accounting

### Before

- 只有基本 AR/AP / reports。
- 冇 credit note、void、month close、P&L、Balance Sheet、bank import。

### After

- `invoices.credited_cents`。
- `credit_notes` / `credit_note_items`。
- Credit note `CN-YYYYMMDD-##`：
  - full / partial
  - Dr revenue / Cr AR
  - PDF
- Invoice / bill void：
  - unpaid only
  - reversing journal
- Month-end close + period lock。
- P&L + Balance Sheet。
- Bank CSV import：
  - standard / debit-credit
  - SHA-256 dedupe
  - exact date + amount match
  - manual match
  - reconciliation。

### UML — credit / void / close

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> Posted: invoice issued
  Posted --> Void: void (unpaid)
  Posted --> PartiallyCredited: credit note
  PartiallyCredited --> FullyCredited: remaining credit
  Posted --> Closed: month-end
  PartiallyCredited --> Closed: month-end
  FullyCredited --> Closed: month-end
  Void --> [*]
  Closed --> [*]
```

---

## Phase 7.5 — AP Lane（支出單）

### Before

- 主要係 AR / 收入流程。
- 支出單冇固定科目、冇統一 supplier bill lane。

### After

- 6xxx 科目：
  - 6010 管理費
  - 6020 水費
  - 6030 電費
  - 6040 商業登記費
  - 6060 消防／維修
  - 6070 清潔
  - 6080 差餉／地租
- `EXPENSE_CATEGORIES.md`。
- SKILL / AGENTS 分 AR lane / AP lane。
- Preview + YES。
- Bill line description 帶 `rin_...` audit link。
- 首批 supplier bills：
  - 中電 HK$***
  - 威尼斯消防 HK$***
  - 恒安 HK$***（已付）
  - 屈臣氏 HK$*** 未開 bill。

### UML — AP lane

```mermaid
sequenceDiagram
  participant U as User
  participant P as Plugin
  participant A as acc CLI
  participant DB as accounting.db

  U->>P: expense image
  P->>A: receipt ingest
  A-->>P: OCR + category suggestion
  P-->>U: preview + YES
  U->>P: YES
  P->>A: bill create
  A->>DB: bill + Dr Expense / Cr AP
  P-->>U: bill number
```

---

## Phase 8 — Track A：Accounting completion

### Before

- Phase 7 documented gaps：
  - supplier bill PDF 未有
  - credit note void / apply / unapply 未有
  - year-end closing 未有
  - bank import 只 exact match
  - opening CSV / audit export / comparative reports 未有

### After — M1–M5

| Milestone | Delivered |
|---|---|
| M1 | Supplier Bill PDF + credit note lifecycle schema + void |
| M2 | Credit note apply / unapply + AR aging credits |
| M3 | Year-end closing + retained earnings |
| M4 | Bank adapters + fuzzy match + month gate |
| M5 | Opening CSV import + audit export + comparative reports |

- Status：implemented 2026-11-24，awaiting owner approval。
- Final verification later：83/83 tests。

### UML — credit note lifecycle

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> Posted: issue
  Posted --> Applied: apply to invoice
  Applied --> Posted: unapply
  Posted --> Void: void
  Applied --> Void: void after unapply
  Void --> [*]
```

---

## Phase 8.5 — Quote-version invoice replacement

### Before

- `/invoice <quote>` 只可以出 invoice。
- 如果同一個 quote 已經有舊 invoice：
  - 未付 → 要人手 void
  - 已付 / pending → 要人手開 credit note
- 冇 preview + YES。

### After

- `/invoice <15-digit quote version>`：
  - 先 preview
  - 列出 action：create / replace / existing / block
  - 必須 YES 才 post
- 未付舊 invoice：自動 void。
- 已付 / pending：自動開 credit note 沖銷新 invoice。
- 保留 quote version selection。

### UML — replace invoice

```mermaid
sequenceDiagram
  participant U as User
  participant P as Plugin
  participant A as acc CLI
  participant DB as accounting.db

  U->>P: /invoice 202011250010201
  P->>A: invoice plan --quote ...
  A->>DB: inspect existing invoice/payments
  A-->>P: action plan
  P-->>U: preview + Reply YES
  U->>P: YES
  P->>A: invoice issue-version
  A->>DB: void unpaid OR credit note
  A->>DB: new invoice + journal
  P-->>U: invoice issued
```

---

## Phase 9 — 15-digit numbering + group onboarding

### Before

- Quote 12 位：`YYYYMMDD + case(2) + version(2)`。
- 不同公司可以有相同 quote number。
- Invoice `INV-YYYYMMDD-##` 冇公司號。
- TEST01 未固定 `000`。
- Group 未綁定公司；client 冇公司名 onboarding。

### After

- Quote 15 位：
  ```text
  YYYYMMDD + 公司號(3) + case(2) + version(2)
  ```
- Invoice：
  ```text
  INV-YYYYMMDD-公司號(3)-##
  ```
- Company number：
  - `TEST01 = 000`
  - Client A/B/C… = `001`, `002`, …
- 18 張 legacy 12-digit quote 已轉 15 位。
- 舊 12 位 quote / 舊 invoice 仍然可讀。
- Group onboarding：
  - `group_bindings`
  - 第一次 bind prompt 一次
  - `公司名稱：...` 設定公司名
  - `onboarding_prompted_at` / `onboarding_completed_at`

### Before / After — numbering

| 文件 | Before | After |
|---|---|---|
| Quote | `202011250101`（12 位） | `202011250000101`（15 位） |
| Invoice | `INV-20201125-01` | `INV-20201125-000-01` |
| Invoice for A | `INV-20201125-01` | `INV-20201125-001-01` |
| Collision | 不同公司可重複 | 公司號 isolation |

### UML — group binding / onboarding

```mermaid
stateDiagram-v2
  [*] --> Unbound
  Unbound --> Bound: /group bind A
  Bound --> Prompted: first bind
  Prompted --> Named: 公司名稱：A Company Ltd
  Named --> Ready: onboarding_completed_at
  Ready --> Ready: /quote /invoice /receipt
```

---

## Phase 10 — Group upload / filing / roles

### Before

- 只有 owner DM receipt ingest。
- 冇 group → company binding。
- 冇 client_user / they_admin。
- 冇 upload batch / `/file` / `/confirm`。
- 冇 SHA / pHash / OCR fingerprint dedup。
- Client 上傳圖片會 drop 或只靠 owner。

### After

- Group `client_user` 上傳觸發 batch。
- `they_admin` / owner 上傳圖片會被 ignore。
- `upload_batches` / `upload_items` / `upload_events`。
- Batch card。
- `/file` prepare（**唔上 Dropbox**）。
- `/skip`。
- `/confirm`：
  - receipt → payment + receipt PDF + Dropbox
  - 其他 type → archive
- Duplicate：
  - SHA-256 exact
  - OCR fingerprint
  - pHash approximation warning
- Permissions：
  - client_user 不可 `/file` / `/confirm` / `/skip`
  - they_admin 可以（即使不在 legacy admin list）
- Dropbox filing 只在 `/confirm`。

### UML — group upload sequence

```mermaid
sequenceDiagram
  participant A as Company A user
  participant T as 政行助手 98765432
  participant BOT as BOT 65432111
  participant P as Plugin
  participant ACC as acc CLI
  participant OCR as OCR
  participant DB as accounting.db
  participant D as THE Y service Dropbox

  A->>BOT: upload receipt image
  BOT->>P: before_agent_reply
  P->>P: resolve group -> company A
  P->>ACC: upload intake
  ACC->>OCR: OCR + fingerprint
  ACC->>DB: upload_batch + upload_item
  ACC-->>P: batch id
  P-->>BOT: batch card
  BOT-->>A: items + commands

  Note over A,D: No Dropbox at /file

  T->>BOT: /file batch ... all receipts
  BOT->>P: admin check
  P->>ACC: upload file
  ACC->>DB: ready_to_confirm

  T->>BOT: /confirm batch ... all
  BOT->>P: admin check
  P->>ACC: upload confirm
  ACC->>DB: payment + journal
  ACC->>D: original 過數單
  ACC->>DB: receipt PDF
  ACC->>D: receipt PDF
  P-->>BOT: receipt PDF
  BOT-->>A: confirmed + PDF
```

### UML — upload item state

```mermaid
stateDiagram-v2
  [*] --> received
  received --> ocr_pending
  ocr_pending --> needs_review
  needs_review --> ready_to_confirm: /file
  needs_review --> skipped: /skip
  needs_review --> duplicate: SHA / OCR fingerprint
  ocr_pending --> duplicate: exact SHA
  ready_to_confirm --> filed: /confirm
  ready_to_confirm --> skipped: /skip
  duplicate --> [*]
  skipped --> [*]
  filed --> [*]
```

### UML — permissions

```mermaid
flowchart LR
  subgraph Group
    C[client_user]
    T[they_admin]
    W[we_super_admin]
  end
  C -->|upload image| B[Batch intake]
  C -->|/file /confirm| X[Denied]
  T -->|upload image| I[Ignored auto-intake]
  T -->|/file /confirm| F[File / posting]
  W -->|/file /confirm| F
```

---

## Phase 11 — Shared service Dropbox + auto-archive

### Before

- Dropbox connection 係 **per-company**。
- Company A 要自己 connect Dropbox。
- Generated quotation / invoice / receipt：
  - 有 local PDF
  - 但唔一定上 Dropbox。
- Receipt PDF 只在 local / WhatsApp，唔一定上 Dropbox。
- 過數單原圖只在 `/confirm` 上傳。
- 使用者 expectation：只有 政行助手 / BOT 有 Dropbox access。

### After

- 單一 **政行助手 / BOT shared service Dropbox**。
- Client A/B/C/D **唔需要 connect Dropbox**。
- Service Dropbox root：
  ```text
  /companies/A/...
  /companies/B/...
  ```
- 自動上傳：
  - Quotation PDF
  - Invoice PDF
  - Receipt PDF
  - 過數單原圖（`/confirm`）
- `/file` 仍然唔上 Dropbox。
- Dropbox path：
  ```text
  /companies/A/quotations/<quote-number>/...
  /companies/A/invoices/<invoice-number>/...
  /companies/A/receipts/<receipt-number>/...
  /companies/A/receipts/YYYY/MM/<slip>
  ```
- CLI：
  ```bash
  acc dropbox connect --service
  acc dropbox upload-service --company A --type quotation --number ... --file ...
  ```

### Before / After — Dropbox ownership

```mermaid
flowchart TB
  subgraph Before["Before Phase 11"]
    A1[Company A] --> DA[Company A Dropbox]
    B1[Company B] --> DBX[Company B Dropbox]
    G1[Generated quote/invoice/receipt] --> L1[local only / optional sync]
  end

  subgraph After["After Phase 11"]
    A2[Company A] -. no Dropbox connection .-> N1[No client Dropbox]
    B2[Company B] -. no Dropbox connection .-> N2[No client Dropbox]
    S[政行助手 / BOT service] --> SD[Shared Dropbox]
    SD --> F1["/companies/A/..."]
    SD --> F2["/companies/B/..."]
    G2[Generated quote/invoice/receipt] --> SD
    U2[A upload 過數單] --> SD
  end
```

### UML — auto-archive sequence

```mermaid
sequenceDiagram
  participant T as 政行助手 98765432
  participant P as Plugin
  participant A as acc CLI
  participant PDF as PDF renderer
  participant DB as accounting.db
  participant D as Shared service Dropbox

  T->>P: /quote /invoice /receipt
  P->>A: create/render PDF
  A->>PDF: generate
  PDF->>DB: document + PDF path
  P->>A: dropbox upload-service
  A->>D: /companies/A/<type>/<number>/...
  P-->>T: PDF sent
```

---

## 4. Current live state

| Item | Value |
|---|---|
| Active company | `TEST01` / `openclaw_account` |
| Company number | `000` |
| Client companies | 未建立 A/B/C/D |
| Quotes | 18 張 legacy 已轉 15 位 |
| Invoices | 舊 invoice 可讀；新 invoice 用 `INV-YYYYMMDD-NNN-##` |
| Group bindings | 0 |
| Group roles | 0 |
| Upload batches / items | 0 |
| Dropbox | `TEST01` active，root `/companies/TEST01` |
| Service Dropbox | 用 `TEST01` connection；如要 THE Y account，需 `acc dropbox connect --service` |
| Tests | 83 / 83 pass |
| Typecheck | clean |
| OpenClaw plugin | `accounting-receipt` reloaded |

### Live migrations / backups

```text
platform 003_company_no.sql
platform 004_group_bindings.sql
platform 005_group_roles.sql
company 011_company_profile.sql
company 012_upload_intake.sql
```

備份：

```text
platform/backups/platform-upload-20261126-110747.db
companies/TEST01/backups/accounting-upload-20261126-110747.db
```

---

## 5. 現時限制 / 未做

| # | 限制 | 影響 | 建議 |
|---|---|---|---|
| 1 | `/link` / `/replace` 未實作 | pHash 近似 duplicate 只可以 `/skip` 或照 confirm | Phase 12 |
| 2 | 非 receipt upload type 只 archive | invoice/bill/statement 未做 accounting posting | 按需求加 |
| 3 | A 的過數單要 match invoice/quote | 冇 match 時 `/confirm` fail | 加 manual attach |
| 4 | `/file` 唔上 Dropbox | 過數單要等 `/confirm` 才上 | 如要即時上，改 flow |
| 5 | Service Dropbox 要先 connect | 未 connect → `/confirm` fail；quote/invoice 只 local | `acc dropbox connect --service` |
| 6 | 舊 historical PDF 未 backfill | 只新文件自動上 | 加 backfill script |
| 7 | 全 generic group ACL 未完成 | 只 upload / file / confirm 權限明確 | 擴展 role matrix |
| 8 | CLI 生成 PDF 未自動上 service Dropbox | Bot 生成才有 auto-upload | 加 CLI sync hook |
| 9 | Lead / 正式 multi-tenant WhatsApp | 仍用 OpenClaw WhatsApp Web | Phase 12 production |
| 10 | 未做 production Dropbox app / restore drill | 仍 test app / local Mac | production hardening |

---

## 6. Physical test（A + 政行助手 + BOT）

```text
98765432 = 政行助手（admin）
65432111 = BOT
67899888 = Company A
```

### 步驟

1. 建立 Company A：
   ```text
   /company A
   ```
   - A = `001`

2. Connect shared service Dropbox：
   ```bash
   acc dropbox connect --service
   ```
   - 用 THE Y Dropbox account
   - A 唔需要 connect

3. Group bind：
   ```text
   /group bind A "A + 政行助手"
   ```

4. A 設定公司名：
   ```text
   公司名稱：A Company Ltd
   ```

5. 政行助手 出 quotation / invoice：
   ```text
   /quote ...
   /invoice ...
   ```
   - 自動上 `/companies/A/quotations/...`
   - 自動上 `/companies/A/invoices/...`

6. A 上傳過數單圖片：
   - Batch card
   - 未上 Dropbox

7. 政行助手 `/file`：
   ```text
   /file batch ub_xxx all receipts
   ```
   - 只 prepare
   - 未上 Dropbox

8. 政行助手 `/confirm`：
   ```text
   /confirm batch ub_xxx all
   ```
   - payment + receipt PDF
   - 過數單原圖上 Dropbox
   - receipt PDF 上 Dropbox
   - receipt PDF send 去 group

9. 驗證：
   - A 打 `/file` → denied
   - 政行助手 上傳圖片 → ignored
   - A 重複上傳同一張 → duplicate
   - Dropbox folder `companies/A/...`

---

## 7. Verification / evidence

- `npm test`：83/83
- `npm run typecheck`：clean
- Plugin reload：`accounting-receipt`
- Phase reports：
  - `docs/PHASE_1-3_REPORT.md`
  - `docs/PHASE_1-5_REPORT.md`
  - `docs/PHASE_6_REPORT.md`
  - `docs/PHASE_6_POLISH_REPORT.md`
  - `docs/PHASE_7_REPORT.md`
  - `docs/PHASE_8_TRACK_A_M1_REPORT.md` … `M5_REPORT.md`
- Recent changes：
  - `docs/CHANGES_15_DIGIT_NUMBERING.md`
  - `docs/CHANGES_GROUP_ONBOARDING.md`
  - `docs/CHANGES_GROUP_UPLOAD.md`
  - `docs/GROUP_UPLOAD_DESIGN.md`

---

## 8. One-line conclusion

> 由 Phase 1 嘅 SQLite 會計核心，到 Phase 8 嘅 accounting completion，再到 Phase 9–11 嘅 15-digit 公司號、group onboarding、client upload batch、role enforcement、shared service Dropbox 同全文件 auto-archive，**政行助手已經由 CLI 會計系統演變成 WhatsApp-first、多公司、可分工嘅會計 workflow**；目前 97/97 tests pass，下一步係 physical test + production hardening。
