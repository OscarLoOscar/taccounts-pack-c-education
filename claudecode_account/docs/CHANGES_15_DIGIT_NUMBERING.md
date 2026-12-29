# Code Changes — 15-digit Quote Number + New Invoice Number

> 更新日期：2026-11-25  
> 目的：quote / invoice 加入 3 位公司號，支援跨公司、跨 version 取回文件。

## 1. 新編號格式

### Quote

```text
YYYYMMDD + 公司號(3) + case(2) + version(2)
= 15 digits
```

例：

```text
202011250020104
= 2026-11-25 + 公司 002 + case 01 + version 04
```

### Invoice

```text
INV-YYYYMMDD-公司號(3)-##
```

例：

```text
INV-20201125-002-01
```

### 公司號

- Platform `companies.company_no`
- 3 digits：`001`, `002`, ... `999`
- `TEST01` = internal `000`
- 客戶公司由 `001`, `002`, … 自動順序分配
- 公司號係 stable；用嚟做文件 namespace

### Legacy

- 舊 12 位 quote number 已經轉做 15 位
  ```text
  202011250101 -> 202011250000101
  ```
- 舊 `INV-YYYYMMDD-##` invoice number 仍然可以讀取
- 舊 invoice 唔會 renumber

---

## 2. 新加 / 改動嘅 code

### 2.1 Platform migration

```text
src/db/migrations/platform/003_company_no.sql
```

- `companies` 加 `company_no TEXT`
- Backfill 現有公司：按建立時間順序 `001`, `002`, ...
- Unique index：
  ```sql
  CREATE UNIQUE INDEX idx_companies_company_no
    ON companies(company_no);
  ```

### 2.2 Company DB migration

```text
src/db/migrations/company/011_company_profile.sql
```

新增：

```sql
CREATE TABLE company_profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  company_no TEXT NOT NULL CHECK (length(company_no) = 3),
  updated_at TEXT NOT NULL
);
```

用途：

- Company DB 自己知道公司號
- Quote / invoice number generator 唔需要讀 platform DB
- `withCompany()` 會由 platform 同步 company_no 去 company profile

### 2.3 Company profile service

```text
src/services/company-profile.ts
```

新增：

```ts
assertCompanyNo(value)
getCompanyNo(db)
setCompanyNo(db, value)
```

- Validate 3 digits
- Read / write `company_profile`
- `getCompanyNo()` 由 quote / invoice generator 使用

### 2.4 Platform repository

```text
src/repositories/platform-repo.ts
```

- `CompanyRow` 加 `company_no`
- `createCompany()`：
  - 自動找下一個 3 位公司號
  - 寫入 `companies.company_no`
  - 上限 `999`
- 新公司唔會重複使用公司號

### 2.5 Company workspace / context

```text
src/db/seed.ts
src/services/company-context.ts
src/services/company-management.ts
```

- `createCompanyWorkspace()` 建立 company profile
- `withCompany()` / `withCompanyAsync()` / `withCompanyPlatformAsync()`：
  - 每次 open company DB 後 sync `company_no`
- `companyToJson()` 加 `companyNo`
- `CompanyJson.companyNo`

### 2.6 Numbering

```text
src/services/numbering.ts
```

#### Quote

```ts
quoteNumber(companyNo, caseDate, caseSeq, version)
```

輸出：

```text
YYYYMMDD + NNN + CC + VV
```

#### Invoice

新增：

```ts
nextInvoiceNumber(db, companyNo, date)
```

輸出：

```text
INV-YYYYMMDD-NNN-##
```

- 用獨立 sequence key：
  ```text
  INV:<companyNo>:<YYYYMMDD>
  ```
- 舊 `nextDailyNumber()` 保持不變，俾 RCT / journal 等其他編號使用

### 2.7 Quote service

```text
src/services/quotes.ts
```

- `insertVersion()` 改為：
  ```ts
  formatQuoteNumber(
    getCompanyNo(db),
    caseDate,
    caseSeq,
    version,
  )
  ```
- 所有新 quote / revised version 自動用 15 位

### 2.8 Invoice service

```text
src/services/invoices.ts
```

- `issueInvoice()` 改用：
  ```ts
  nextInvoiceNumber(db, getCompanyNo(db), issueDate)
  ```
- `resolveInvoiceReference()` 支援：
  - 新 invoice：`INV-YYYYMMDD-NNN-##`
  - 舊 invoice：`INV-YYYYMMDD-##`
  - 新 compact form
  - 15 位 quote number
- 12 位 legacy quote number 仍然支援

### 2.9 Payment / receipt reference

```text
src/services/payments.ts
src/services/receipt-ingest.ts
```

- 支援 15 位 quote number
- 支援新 invoice number
- `resolveReceiptReference()` 可以由新 invoice number 找 payment
- Receipt attach 可以接受：
  - 12 / 15 位 quote number
  - 新 / 舊 invoice number

### 2.10 OCR

```text
src/ocr/extract.ts
src/ocr/ollama.ts
```

- Quote number 正則：
  ```text
  \d{15} | \d{12}
  ```
- Invoice number 正則：
  ```text
  INV-\d{8}-\d{3}-\d{2} | INV-\d{8}-\d{2}
  ```
- Vision prompt 更新為新格式，同時保留 legacy

### 2.11 WhatsApp plugin parser

```text
openclaw-plugin-receipt/index.mjs
openclaw-plugin-receipt/lib/documents.mjs
```

更新：

- `/quote` 接受 15 位 quote number（同時接受舊 12 位）
- `/invoice` 15 位 quote version 會 trigger preview + YES
- `/invoice INV-YYYYMMDD-NNN-##` 可以取回新 invoice PDF
- PDF intent / receipt intent 支援 15 位
- Recurring invoice 建立 quote 後可以讀 15 位 quote number
- 新 invoice regex：
  ```text
  INV-\d{8}-\d{3}-\d{2}
  ```
- Help 文字更新：
  ```text
  /quote <15位報價號>
  /invoice <完整15位報價版本>
  ```

### 2.12 Company display

```text
src/cli/index.ts
openclaw-plugin-receipt/index.mjs
```

- CLI `company list` 顯示公司號
- WhatsApp `/company tenants` 顯示公司號
  ```text
  001 openclaw_account
  ```

### 2.13 Tests

更新：

```text
tests/phase2.test.ts
tests/party-reuse.test.ts
tests/pdf.test.ts
tests/company-management.test.ts
tests/plugin-documents.test.mjs
```

新增 / 驗證：

- 新 quote number 係 15 位
- 新 invoice number 係 `INV-YYYYMMDD-NNN-##`
- Legacy 12 位 quote 仍然 parse
- Legacy invoice 仍然 resolve
- Company number 自動分配
- PDF / invoice reference resolve
- Receipt reference 由新 invoice number 找 payment

### 2.14 Company number set

```text
src/services/company-management.ts
src/cli/index.ts
```

新增：

```bash
acc company number set --code TEST01 --number 000
```

- Validate 3 digits
- Unique check
- Update platform `companies.company_no`
- Sync company DB `company_profile`

### 2.15 Quote renumber

```text
src/services/quote-renumber.ts
src/cli/phase2.ts
```

新增：

```bash
acc quote renumber --company TEST01 --dry-run
acc quote renumber --company TEST01 --json
```

功能：

- 將 12 位 quote number 轉 15 位
- Insert company number after `YYYYMMDD`
- 更新：
  - `quotations.number`
  - `quotations.version`（如有 collision）
  - `quote_cases.accepted_number`
  - `receipt_ingests.extracted_json.quote_number`
  - PDF/HTML path 清空，下次 regenerate
- Collision：
  - 先按 `issue_date DESC, created_at DESC` 排序
  - 有 collision 就找同 case 下一個 free version
  - Audit `quote.renumber`

---

## 3. 現有 database 狀態

已 backup：

```text
platform/backups/platform-numbering-20261125-203257.db
platform/backups/platform-renumber-20261126-093335.db
companies/TEST01/backups/accounting-numbering-20261125-203257.db
companies/TEST01/backups/accounting-renumber-20261126-093335.db
```

已 apply：

```text
platform migration 003_company_no.sql
company migration 011_company_profile.sql
quote renumber (18 legacy quotes)
```

目前：

```text
TEST01 company_no = 000
company_profile.company_no = 000
```

舊 quote：

- 18 張舊 12 位 quote 已轉 15 位
- `202011250101` -> `202011250000101`
- `quote_cases.accepted_number` 已同步
- 舊 PDF path 已清空，下次攞 PDF 會重新 generate

舊 invoice：

- 保留舊 invoice number
- 仍然可以 retrieve

新 quote / invoice：

- 用 15 位 / 新 invoice format

---

## 4. 例子

### 新 quote

```text
202011250020104
```

- 2026-11-25
- 公司 002
- case 01
- version 04

### 新 invoice

```text
INV-20201125-002-01
```

### 取回

```text
/quote 202011250020104
/invoice INV-20201125-002-01
```

### 舊 quote 仍然可以

```text
/quote 202011250101
```

### 舊 invoice 仍然可以

```text
/invoice INV-20201125-01
```

---

## 5. 公司號 mapping 注意

已決定：

```text
TEST01 = 000（internal）
客戶公司 = 001, 002, 003 ...
```

所以：

```text
A = 001
B = 002
C = 003
D = 004
```

已加 command：

```bash
acc company number set --code TEST01 --number 000
```

- 可以手動改公司號
- 公司號 unique
- 改完會同步 company profile
- 舊文件號碼唔會自動改；只影響新文件

---

## 6. 未做

以下仍然係 design，未實作：

- Group → company binding
- `client_user` / `they_admin` roles
- B upload batch
- `/file` prepare
- `/confirm` accounting + Dropbox
- Dedup SHA / pHash / OCR fingerprint
- Group batch card

今次只完成 **文件編號格式 + company number infrastructure**。

---

## 7. 驗證

```text
97/97 tests pass
typecheck clean
Plugin reloaded
```

新 quote / invoice 會用：

```text
Quote:   YYYYMMDD + 公司號(3) + case(2) + version(2)
Invoice: INV-YYYYMMDD-公司號(3)-##
```
