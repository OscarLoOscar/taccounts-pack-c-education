# 政行助手 — Project Status

- Last updated: 2026-11-30
- Status: **Phase 1–8 Track A complete**; Phase 8.5–11 15-digit numbering / group onboarding / group upload filing / shared service Dropbox implemented; **OpenClaw → Claude Code migration implemented and cut over 2026-11-28**; Track B deferred
- Verification: **125/125 tests pass** (Node 26.13.1), `npm run typecheck` clean
- Phase 1–now summary: `docs/PHASE_1_TO_NOW_SUMMARY.md`
- Migration detail: `docs/CLAUDECODE_MIGRATION.md`
- Active company: `LAC` / `政行助手`
- **2026-11-30 rename**：company code `TEST01` → `LAC`；display/legal name
  `openclaw_account` → `政行助手`；local paths、`data/inbox`、Dropbox
  `/companies/TEST01` → `/companies/LAC`、historical PDF filenames 已搬。

---

## 0. 2026-11-28 — OpenClaw → Claude Code

Runtime front door 已由 OpenClaw gateway + plugin 改為：

- `bin/bridge`：Baileys 7 WhatsApp transport + deterministic command router
  （ACL、upload intake、reminders、recurring、help、status）。
- `claude -p` headless fallback：只處理 router 放行嘅自然語言訊息；
  工具限制為 `./bin/acc` + accounting skill，逐訊息 budget/timeout。
- `bin/wa`：OpenClaw-compatible shim，俾 router／ops scripts 用 loopback
  control port 發訊息。
- 本機 Ollama OCR pipeline **完全不變**（qwen3-vl + Tesseract + gpt-oss）。

舊 state／workspace／WhatsApp auth 已自動複製去
`~/.claudecode-accounting/`。**2026-11-28 14:53 HKT 已完成 production
cutover**：OpenClaw gateway + 舊 `com.openclaw.accounting.*` jobs 已停；
live DB 用 `sqlite3 .backup` 同步；bridge LaunchAgent 已啟動；WhatsApp 用
搬過嚟嘅 Baileys 7 auth 直接連上（**冇需重新掃 QR**）。Cutover 前 snapshot：
`.locks/pre-cutover-20261128-145304/`。Rollback：
`scripts/rollback-bridge-to-openclaw.sh --yes`。

測試：97 個原有測試 + 14 個 bridge 測試 = **111/111 pass**（其後 party numbering / recurring 更新增至 **125/125**）。

### 2026-11-28 — Party numbering + recurring group delivery

- 每個 customer/supplier 有穩定 3 位 `party_no`（migration `014_party_no.sql`）；
  `ABC` = `001`、`ABVD` = `002`。
- `/company list` 改為 3 位並按 `party_no` 排序：`002 ABVD`。
- 新 quote / invoice / receipt 用客戶自己嘅 3 位號碼：
  - `202011280020101`（ABVD quote）
  - `INV-20201128-002-01`
  - `RCT-20201128-002-01`
- Existing documents 保留舊號碼，唔會自動 renumber。
- Recurring invoice 預設發去 group；`/recurring group <id>` 設定目標 group；
  個人可用 `/recurring dm on|off` 選擇收／唔收 DM copy。
- 詳細：`docs/CHANGES_PARTY_NUMBERING_RECURRING.md`。

### 2026-11-30 — File tools（#3 / #4）

- **#3**：`acc upload history` + WhatsApp `/files filed`、batch detail、月份、
  全公司 view；只列 `filed`／`partially_filed` batch，附 Dropbox folders。
- **#4**：
  - `/files <folder> [filter]` 每頁 10 個，`/files next`／`/files prev`。
  - `/get <alias|filename|文件號碼|last invoice|batch-id>` 直接發送檔案。
  - `/find <filename|文件號碼|keyword>` 搜尋 exports。
  - `/zip <folder> [filter]`：PDF ZIP，最多 100 個檔案／40 MB。
  - 短 alias（A1／R1／G1／B1）配 15 分鐘 listing state。
  - 限制：只搜 exports 檔名／文件號碼；Dropbox-only upload 未支援 download；
    `/find` 未支援 OCR 金額搜尋。
- Tests：**125/125 pass**。

### 2026-11-30 — One WhatsApp + per-group company

> 2026-12 更新：item 語法已改為 `<服務> <數量>@<單價>`（每行一個 item；
> 冇 `@` 嘅行 = 上一個 item 嘅 Description）。以下 group quote 例子係當時記錄。

- 移除 router 對 `accountId === 'test01'` 嘅 hardcode；bridge account 只係
  transport，company 由 group binding（DM 用 active company）決定。
- Group 內 `/company current`、`/company list` 只用 group 綁定公司；
  group 未綁定會明確提示。
- Group 內 `/company <OTHER>` 被 block；要轉公司用 `/group bind` 或喺 DM 用
  `/company`。
- Group 回覆加 `🏢 <CODE>` prefix（files / tree / recurring / OCR / 上傳等）；
  PDF caption 亦加 `🏢 <CODE>｜...`。
- PDF header、document number 不變：header 仍然係 issuer tenant。
- CLIENT01-group 由 CLIENT01 tenant 改綁 **LAC（政行助手）**，label `CLIENT01-group`；
  CLIENT01 係 client/group label，唔係 issuer。CLIENT01 tenant 數據保留作 legacy。
- `/quote` 支援 `/company list` 嘅 3 位客戶號（例如 `/quote 001 ...`）。
- `group_bindings.customer_name`（migration `008_group_customer.sql`）：
  group 可以綁一個 customer；CLIENT01-group = LAC issuer + customer **CLIENT01**。
- Group 已綁 customer 時，`/quote` 語法改為
  `/quote <服務> <單價> <數量> ...`，customer 自動用 group customer。
  - `/quote service 2 200 SSERVER 1 500 POPO 5 1000`
  - → issuer/header LAC、customer CLIENT01、total 5,900、filename LAC-...
  - `/quote abd 1000 3 hduf 4 500` 亦正確 parse 成兩個 items，
    唔會再跌落 Claude fallback 當 `abd` 係客戶。
- Group 未綁 customer 時，仍然用 `/quote <customer> <service> <price> <qty> ...`。
- 新增 WhatsApp `/quote accept <quote>`；另外 `/invoice <quote>` 支援
  **一 step**：quote 未 accept 時，preview 回 `YES` 會先自動 accept，再 issue
  invoice。`/quote accept` 仍然可以單獨用。
- Tests：**125/125 pass**。

---

## 1. One-page summary

政行助手是一個 WhatsApp-first、香港 SME、HKD、無 VAT 的會計系統：

- 多公司 SQLite（`platform.db` + 每公司一個 `accounting.db`）
- 報價版本、發票、supplier bill、收款／付款、AR/AP、double-entry journal
- HTML → PDF（Quotation / Invoice / Receipt / Credit Note）
- Dropbox 原檔／PDF／加密 backup
- WhatsApp bridge（Baileys）+ Claude Code NL fallback，Ollama 本地模型
- 收據 OCR → 配對 → pending payment → YES → posted
- 月結、P&L、Balance Sheet、bank CSV import
- WhatsApp command router（company、reminders、admin ACL）

**Phase 7 本身 scope 已完成**，但有 documented limitations（見 §4）。  
**Phase 8 Track A（會計收尾）M1–M5 已實作**：Supplier Bill PDF、Credit Note void/apply/unapply、Year-end closing、Bank adapters + fuzzy match + month gate、Opening CSV import + audit export + comparative reports。另加 **quote-version invoice selection**：`/invoice <12-digit quote>` preview + YES，未付舊 invoice 自動 void，已付／有 pending 收款就用 credit note 沖銷新 invoice。等 owner approval；Track B 暫緩（見 §5）。

---

## 2. Phase history

| Phase | 主題 | 狀態 | 主要交付 |
|---|---|---|---|
| 1 | Foundation / Schema | ✅ | 多公司 SQLite、migration、seed、CLI skeleton、money helpers |
| 2 | Accounting Core + CLI | ✅ | 報價版本、發票、supplier bill、payment、journal、opening、基本報表 |
| 3 | HTML → PDF | ✅ | Quotation / Invoice / Receipt / Credit Note PDF、中文、watermark、SHA-256 |
| 4 | Dropbox API | ✅ | OAuth PKCE、upload/move/sync、加密 backup/restore |
| 5 | OpenClaw + WhatsApp | ✅ → migrated | 原 OpenClaw gateway/plugin；2026-11-28 改為 Baileys bridge + Claude Code fallback |
| 6 | OCR Receipt Ingest | ✅ | 相片 OCR → 配對 → pending payment → YES → posted；auto image hook 21.7s |
| 6.5 | WhatsApp Command Router（追加） | ✅ | company commands、reminders、admin/ACL、custom help |
| 7 | Management Accounting | ✅ | Credit note、void、month-end、P&L、Balance Sheet、bank CSV import |
| 7.5 | 支出單 AP Lane（追加） | ✅ | 6xxx 支出科目、分類規則、supplier bill 流程、首批 4 張單 |
| 8 | Production Hardening / Productization | ⏳ | scope 未鎖定（見 §5） |

### Phase 1 — Foundation / Schema

- TypeScript project skeleton（`src/`、`tests/`、`bin/acc`）。
- Platform DB：users、companies、company_users、company_channels、dropbox_connections、platform_audit。
- Company DB：accounts、parties、quote_cases、quotations、quote_items、invoices、invoice_items、bills、bill_items、payments、payment_allocations、journal_entries、journal_lines、documents、opening_balances、opening_items、month_closings、sequences、audit_log。
- Migration runner（`schema_migrations`、idempotent）；WAL、foreign_keys、busy_timeout、synchronous。
- Seed 香港 SME default chart + `LAC`。
- Money helpers：integer HKD cents，不用 floating point。
- `acc doctor`、`acc migrate --all`、`acc company create/list`。

### Phase 2 — Accounting Core + CLI

- 報價 `YYYYMMDDCCVV`；revise 保留舊版 `superseded`；accept 鎖定 case。
- 發票 `INV-YYYYMMDD-##`；Dr AR / Cr Revenue。
- Supplier bill `BILL-YYYYMMDD-##`；Dr Expense / Cr AP。
- Payment in/out、partial allocation、pending/confirm。
- Journal double-entry、Dr = Cr、posted immutable、reverse。
- Opening balance（account-level TB + AR/AP）；post 後鎖定。
- Reports：Trial Balance、Cash Book、General Journal、AR/AP Aging。

### Phase 3 — HTML → PDF

- Quotation / Invoice / Receipt / Credit Note templates。
- 中文（PingFang TC / Noto Sans TC）、watermark `SUPERSEDED` / `ACCEPTED` / `PAID`。
- Playwright A4 PDF；HTML / JSON snapshot、SHA-256、template version、`documents` row。
- `acc pdf quote/invoice/receipt/credit-note`。
- 樣本：`samples/phase3/*.pdf`。
- Phase 1–3 三次 review：command surface、one-minute workflow、security / data integrity。

### Phase 4 — Dropbox API

- OAuth PKCE；refresh token 加密儲存。
- Per-company connection；`acc dropbox connect/status/test`。
- Upload / move / list / delete；content hash dedupe；`mode: add`。
- 生成 PDF 自動 sync。
- `acc dropbox backup`：SQLite `.backup` → AES-256-GCM → Dropbox `/backups/<company>/` + local copy。
- `acc dropbox restore`：decrypt + `integrity_check`。
- Path traversal / token leakage guards；429/5xx retry。
- 真 Dropbox 帳戶實測。

### Phase 5 — OpenClaw + WhatsApp（historical；2026-11-28 migrated to Claude Code bridge）

- OpenClaw 2026.11.7；Node 24.22.1；LaunchAgent；只 bind `127.0.0.1:18789`。
- Ollama：`gpt-oss:120b`（text）、`qwen3-vl:8b-instruct`（image）。
- Agent `test01`；workspace `~/.openclaw/workspace-test01`。
- Accounting skill + `bin/acc` wrapper（Node 26.13.1 + project `.env`）。
- WhatsApp `test01`（+15550009010）；DM pairing；group allowlist；binding `test01 → test01`；company mapping `LAC → whatsapp:test01`。
- Security hardening：`tools.profile=minimal`、`exec/read/ask_user` only、deny web/browser/plugins、`elevated=false`、workspaceOnly、loopback only；0 critical。
- 真實 WhatsApp → agent → skill → `acc` CLI 端到端測試。

### Phase 6 — OCR Receipt Ingest（+ Polish）

- `qwen3-vl:8b-instruct` vision → Tesseract cross-check → `gpt-oss:120b` structure → Zod。
- SHA-256 duplicate detection。
- Match invoice/quote number → amount + date + payer fuzzy → `needs_review` / unmatched。
- 不 auto-post；一定要 YES。
- 確認後：Dropbox rename/move、OCR JSON sidecar、payment + journal、receipt PDF、audit。
- Auto image hook（plugin `accounting-receipt`，`before_agent_reply`）；實測 21.7s。
- Late YES fallback；multiple pending 要 `YES <ingest-id>`。
- 停用 noisy proactive automation。

### Phase 6.5 — WhatsApp Command Router（追加）

- CLI：`company ensure/show/use/current/list/rename/bank set/show --json`。
- Active company：`data/active-company.json`（0600）。
- Plugin `before_dispatch` command router；`/company`；`/myid`；custom `/help` rewrite。
- Reminders：one-off / daily / weekly / monthly / news；HKT；list / Del / edit；自然語言「提醒我」；30s scheduler；5 分鐘 retry；Google News RSS → Bing fallback。
- Access control：`~/.openclaw/accounting/access.json`（0600）；owner 永遠 admin、不可 ban/unadmin；DM gate；group gate；13 個 admin commands。
- 43/43 tests pass；plugin load 正常。

### Phase 7 — Management Accounting

- Schema：`invoices.credited_cents`、`credit_notes` / `credit_note_items`、`bank_transactions`（unique source hash）。
- Credit notes：`CN-YYYYMMDD-##`；full/partial；Dr revenue / Cr AR；AR aging 用 `total − paid − credited`；PDF。
- Void：`invoice void` / `bill void`，只限未付；reversing journal；status `void`。
- Month-end close：balance check、reject draft、period lock。
- P&L；Balance Sheet（current earnings 入 equity；balanced check）。
- Bank CSV import：standard / debit-credit；SHA-256 dedupe；exact date + amount auto-match；manual match；reconciliation。
- 31/31 tests pass；real CLI demo。

### Phase 7.5 — 支出單 AP Lane（追加）

- `LAC` chart 新增：6010 管理費、6020 水費、6030 電費、6040 商業登記費、6060 消防／維修、6070 清潔、6080 差餉／地租。
- `~/.openclaw/workspace-test01/skills/accounting/EXPENSE_CATEGORIES.md`。
- `SKILL.md` / `AGENTS.md`：AR lane（過數紙）／AP lane（支出單）；preview + YES；bill line description 帶 `rin_...` audit link。
- 首批：
  - `BILL-20260806-01` 中電 HK$***（未付）
  - `BILL-20260917-01` 威尼斯消防 HK$***（未付）
  - `BILL-20260701-01` 恒安 HK$***（已付；`PAY-20260701-01`）
  - 屈臣氏：用戶指示 HK$***，未開 bill；原檔保留。

---

## 3. Current system state

| 項目 | 狀態 |
|---|---|
| Active company | `LAC` / `政行助手` |
| Companies | 2（`LAC`、`CLIENT01`） |
| Accounts | 32（25 default + 7 expense categories） |
| Parties | 14 |
| Quotes / Invoices | 25 / 14 |
| Supplier bills | 3（1 paid、2 outstanding） |
| Payments | 6 |
| Journal entries | 23 |
| Receipt ingests | 12 |
| Documents | 68 |
| Month closings / Fiscal year closings / Credit notes / Bank txns | 0 / 0 / 0 / 0（功能已實作，未有真實數據） |
| WhatsApp | `test01`，bridge connected / healthy；OpenClaw gateway stopped |
| Dropbox | active，root `/companies/LAC` |
| Tests | 125/125 pass（Node 26.13.1） |
| Typecheck | clean |
| WhatsApp bridge | `com.claudecode.accounting.bridge` running（Baileys 7），router + Claude Code fallback |
| Runtime | Node 26.13.1；bridge + control port 只 bind loopback |

---

## 4. Phase 7 — what is done and what is not

### 4.1 Done（Phase 7 scope 全部交付）

- Credit notes（full/partial）+ PDF + list/show。
- Invoice / bill void（unpaid only）+ reversing journal。
- Month-end close + period lock。
- P&L + Balance Sheet。
- Bank CSV import + dedupe + auto-match + manual match + reconciliation。
- 31/31 tests；real CLI demo。

### 4.2 Not done / documented limitations

| # | Item | 影響 | 建議處理 |
|---|---|---|---|
| 1 | Credit note **void** 未實作 | 開錯 CN 只能再開 adjustment | Phase 8 |
| 2 | Credit note **application to future invoices** 未實作 | AR 會殘留 credit balance，要人手 offset | Phase 8 |
| 3 | Paid invoice/bill **不可 void**（by design） | 已付單要 CN / adjustment | 設計如此；文件已寫 |
| 4 | Month-end close **不要求 bank reconciliation** | 可以喺未對銀行嘅情況下照 close | Phase 8（加 warning / block option） |
| 5 | Bank CSV 只支援 standard columns | HSBC / Hang Seng 匯出要人手改 column | Phase 8 |
| 6 | Auto-match 只做 **exact date + amount** | 日期差一日 / 手續費差額 / reference 匹配唔到 | Phase 8（fuzzy / reference rules） |
| 7 | **Year-end closing + retained earnings rollover** 未實作 | P&L / BS 只有 current earnings；年結要人手 | Phase 8 |
| 8 | 未支援 **credit note 自動沖銷** / partial offset | 同上 #2 | Phase 8 |

### 4.3 Not Phase 7, but still missing（overall gaps）

| # | Gap | 現況 | 影響 |
|---|---|---|---|
| 1 | **Roles / permissions** | `company_users` schema + repo 存在，但冇 `acc user` CLI、plugin 亦冇 enforce role matrix | 任何人只要入到 bot 就可以做會計操作；production 唔安全 |
| 2 | **Supplier bill PDF** | SPEC 有 `LAC_BILL-..._SupplierName.pdf`，但 `acc pdf` 只有 quote/invoice/receipt/credit-note | 供應商單冇 PDF 存檔 |
| 3 | **Per-user / per-group company binding** | Company selection 係 OpenClaw account global | 多公司 / 多人用會互相影響 |
| 4 | **Multi-tenant onboarding** | 只有 LAC；per-company WhatsApp / Dropbox 未 built | 未可以正式服務多間公司 |
| 5 | **Official WhatsApp Cloud API** | 用 Baileys WhatsApp Web（bridge） | 商業 multi-tenant 有 ban / compliance risk |
| 6 | **Production Dropbox app / credentials** | 用 test app + test root | 未分 production / test |
| 7 | **OCR limitations** | Tesseract English-only；PDF input 未保證；未有 batch benchmark | 中文 / 大批量效果未證明 |
| 8 | **Security production hardening** | Loopback only、exec full trust、workspaceOnly；3 warnings accepted for local single-operator | 上 production 要再收緊 |
| 9 | **Hosting / uptime / backup drill** | 本地 Mac；backup 有但未做定期 restore drill | 未達 production SLA |
| 10 | **Reminder edge cases** | Gateway 熄機時個別 minute 會 miss；one-off catch-up 24h；`/leave` 唔可以真正退群 | 可用性限制 |
| 11 | **VAT / payroll / MPF / multi-currency** | SPEC v1 out of scope | 唔係 bug；未來 scope |
| 12 | **HTTP API / web dashboard** | 未有 | 只有 CLI / WhatsApp |
| 13 | **Subscription billing** | SPEC v1 out of scope；productization 先要 | 未可以賣 SaaS |

---

## 5. Phase 8 — Track A selected

**Decision 2026-11-24: Phase 8 行 Track A（Accounting completion）。** Track B（production / multi-tenant）暫緩。詳細執行計劃：`docs/PHASE_8_TRACK_A_PLAN.md`；M1 報告：`docs/PHASE_8_TRACK_A_M1_REPORT.md`。

### Track A progress

| Milestone | Content | Status |
|---|---|---|
| M1 | Supplier Bill PDF + Credit Note lifecycle schema + void | ✅ Implemented 2026-11-24 — awaiting approval |
| M2 | Credit note apply / unapply + AR aging credits | ✅ Implemented 2026-11-24 — awaiting approval |
| M3 | Year-end closing + retained earnings | ✅ Implemented 2026-11-24 — awaiting approval |
| M4 | Bank adapters + fuzzy matching + month gate | ✅ Implemented 2026-11-24 — awaiting approval |
| M5 | Opening CSV import + audit / comparative reports | ✅ Implemented 2026-11-24 — awaiting approval |

### Pending / not done

| Item | Status |
|---|---|
| HSBC / Hang Seng real CSV sample verification | ⏳ Pending owner upload；built-in adapters 係 best-effort；custom mapping JSON 已可用 |
| Batch receipt benchmark / better Chinese OCR | Future |
| Roles enforcement / multi-tenant / official WhatsApp Cloud API | Track B |

Phase 8 原本在文件中只是「candidate」；以下係兩條 track 嘅定義，A 已選。

### Track A — Accounting completion（建議先做）

目標：令盤數可以正式年結、審計、對銀行。

1. **Year-end closing + retained earnings rollover**
   - Close fiscal year、roll P&L 去 retained earnings、開新年度。
   - 鎖定已關年度；調整用 adjustment journal。
2. **Credit note 完整生命週期**
   - Credit note void。
   - Credit note application / offset to future invoices；AR credit balance 自動建議沖銷。
3. **Supplier bill PDF**
   - `acc pdf bill --company ... --number BILL-...`，跟 SPEC 命名 `LAC_BILL-..._SupplierName.pdf`。
4. **Month-end + bank reconciliation 整合**
   - Close 前檢查 bank reconciliation；未對可以 warn 或 block（owner 可 override）。
5. **Bank-specific CSV adapters**
   - HSBC、Hang Seng 等 column mapping；可配置 mapping file。
   - Fuzzy matching：日期 ±N 日、金額差額、reference / description。
6. **Opening balances / real company onboarding**
   - 真實公司 2027-01-01 opening；CSV import；opening AR/AP tie-out。
7. **Audit / reporting 收尾**
   - Audit log viewer / export；P&L / BS comparative period；month-end checklist。

### Track B — Production hardening / multi-tenant

目標：由「本地單一公司」變成「可以正式服務多間公司」。

1. **Users + roles**
   - `acc user add/list/remove --company --role`。
   - Enforce SPEC role matrix：`platform_admin` / `company_admin` / `accountant` / `viewer`。
   - WhatsApp sender → user → company role mapping；DM / group 都要 check。
2. **Per-company WhatsApp / Dropbox**
   - 每間公司一個 WhatsApp account + 一個 Dropbox connection。
   - Production Dropbox app；per-company OAuth；test / production 分開。
   - Company selection per user / group（唔再係 global）。
3. **Onboarding**
   - 開公司、seed chart、set bank、invite users、connect WhatsApp / Dropbox。
   - 真實公司 opening balances + 首批 data import。
4. **Official WhatsApp Cloud API**
   - 評估 Meta Cloud API / Tech Provider；per-company WABA / phone number、templates、opt-in。
   - 保留 WhatsApp Web 作 internal / low-volume fallback。
5. **Security / ops**
   - Secrets management（Keychain / env / vault）、least privilege、rate limit、data isolation。
   - Hosting 決定（Mac Studio vs cloud VPS）；uptime、monitoring、nightly backup、定期 restore drill。
   - Production security audit；收緊 exec / filesystem 權限。
6. **OCR / reliability**
   - Batch receipt benchmark；中文 OCR 改善；PDF input 支援；失敗 retry / queue。
7. **Optional productization**
   - Web dashboard / HTTP API。
   - Subscription billing、branding、support tooling（SPEC v1 out of scope；productization 先做）。

### 建議次序

1. **Track A 先做**：year-end、credit note application/void、bill PDF、bank adapters、reconciliation gate。呢啲直接影響盤數正確性。
2. **Track B 後做**：roles、per-company onboarding、official WhatsApp API、production hosting。呢啲直接影響可唔可以安全地服務真實客戶。
3. 如果目標只是「自己公司用」：Track A + roles（最小）已足夠；multi-tenant / Cloud API 可以延後。
4. 如果目標是「賣 SaaS」：Track B 必須，並且要先解決 WhatsApp Cloud API / compliance。

---

## 6. References

- `docs/SPEC.md` — full spec
- `docs/CLAUDECODE_MIGRATION.md` — OpenClaw → Claude Code architecture, parity, cutover, rollback
- `docs/MIGRATION_REPORT_2026-11-28.md` — 逐 step before/after、cutover 問題同修正、file inventory
- `docs/COMMANDS.md` — CLI command list
- `docs/WORKFLOW_1MIN.md` — one-minute receipt workflow
- `docs/PHASE_1-3_REPORT.md`
- `docs/PHASE_4_REPORT.md`
- `docs/PHASE_5_REPORT.md`
- `docs/PHASE_6_REPORT.md` / `docs/PHASE_6_POLISH_REPORT.md`
- `docs/PHASE_7_REPORT.md`
- `docs/COMMAND_ROUTER_REPORT.md`
- `docs/REVIEW.md`
- Workspace：`~/.openclaw/workspace-test01/skills/accounting/SKILL.md`、`EXPENSE_CATEGORIES.md`
