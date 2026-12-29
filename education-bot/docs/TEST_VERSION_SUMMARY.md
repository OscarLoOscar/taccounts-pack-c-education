# 政行助手 — Test Version Summary & Client Tailoring Checklist

- Date: 2026-11-24
- Version: Test / pilot build（Phase 1–7 + Phase 8 Track A M1–M5）
- Verification: **64/64 tests pass**；`npm run typecheck` clean
- Live test setup: 1 company (`LAC`)、1 WhatsApp account (`test01`)、1 Dropbox (`info@example.com`)

---

## 1. 一句總結

呢個 test version 已經係一個**可以行完整會計流程嘅單公司系統**：報價 → 發票 → 收款 → 供應商單 → 付款 → 分類 → 月結 → 年結 → 報表 → PDF → Dropbox → WhatsApp 操作。

但佢仍然係**單公司、單 WhatsApp、單 Dropbox、冇 role enforcement、本地 Mac hosting** 嘅 pilot build；賣俾唔同公司時，部分係 config，部分要 tailor-made code。

---

## 2. 已完成（Test version 做到乜）

| 範疇 | 做到乜 | 狀態 |
|---|---|---|
| 多公司資料 | Platform DB + 每公司一個 SQLite accounting DB；可 create/switch/rename/list | ✅ |
| Chart of accounts | 香港 SME default chart；可加科目（data） | ✅ |
| 報價 | 版本 `YYYYMMDDCCVV`；revise / accept / superseded / PDF | ✅ |
| 發票 | 由 accepted quote 開 `INV-YYYYMMDD-##`；AR / journal / PDF | ✅ |
| Supplier bill | `BILL-YYYYMMDD-##`；AP / journal / bill PDF | ✅ |
| 收款／付款 | In/out、partial allocation、pending/confirm、receipt PDF | ✅ |
| Credit note | Issue / void / apply / unapply；full/partial；AR credit aging | ✅ |
| Journal | Double-entry、Dr=Cr、posted immutable、reverse | ✅ |
| Opening balances | CLI set / CSV import / template / confirm；AR/AP tie-out | ✅ |
| 報表 | Trial balance、cashbook、general journal、AR/AP aging、P&L、Balance Sheet | ✅ |
| Comparative reports | P&L / Balance Sheet current vs previous + variance | ✅ |
| Month-end | `month check`、close、draft/ledger checks、bank recon gate | ✅ |
| Year-end | Close FY、P&L → Retained Earnings、closed-year lock | ✅ |
| Bank statement | CSV import、standard/HSBC/Hang Seng best-effort、custom mapping、dedupe | ✅ |
| Bank matching | Exact + fuzzy date/amount、reference matching、dry-run、reconciliation | ✅ |
| PDF | Quote / Invoice / Bill / Receipt / Credit Note；中文、watermark、SHA-256 | ✅ |
| Dropbox | Upload / sync / encrypted backup / restore；per-company root | ✅ |
| Audit | Audit log、filters、CSV export | ✅ |
| WhatsApp bot | Company commands、reminders、admin/ACL、`/help`、`/myid` | ✅ |
| 收據 OCR | 相片 → OCR → 配對 → pending payment → YES → posted | ✅ |
| 支出單 AP lane | 相片存檔 + 支出分類 + supplier bill preview/YES（LAC 已加 6010–6080） | ✅ |
| WhatsApp 單據 PDF | `/quote` 建立報價；`/quote <號碼>`、`/invoice`、`/receipt` 回 PDF | ✅ |
| WhatsApp 1:1 + 群組 | DM 及群組都用得；`/addgroup`、`/allow all`、`/allow <phone>`；群組 PDF 回同一 group | ✅ |
| Tests | 69/69 pass、typecheck clean | ✅ |

---

## 3. 未完成 / 限制

### 3.1 產品功能

| 未做 / 限制 | 影響 | 備註 |
|---|---|---|
| Roles / permissions enforcement | 只有 owner/admin/allowlist；冇 company_admin/accountant/viewer 權限矩陣 | Schema/repo 有，CLI/plugin 未 enforce |
| Multi-tenant onboarding | 未可以自助開公司、per-company WhatsApp / Dropbox | Track B |
| 每公司獨立 WhatsApp / Dropbox | 而家係一個 test account | Track B |
| Official WhatsApp Cloud API | 用 WhatsApp Web (Baileys)；商業 multi-tenant 有合規/ban risk | Track B |
| Payroll / MPF | 未支援 | SPEC v1 out of scope |
| VAT | 香港沒有；未支援其他地區 | Out of scope |
| Multi-currency / FX | 只 HKD | Out of scope |
| Inventory / project / department / budget | 未支援 | 需要 tailor-made |
| Approval workflow / segregation of duties | 只有 YES 確認 | 需要 tailor-made |
| Web dashboard / HTTP API | 未有 | Optional |
| Subscription billing | 未有 | Productization |
| Cash flow statement / custom report builder | 未有 | 需要 tailor-made |
| Credit note partial unapply by amount | 只可以整條 application / 整張 invoice | M2 限制 |
| Credit note PDF VOID watermark | 未有 | Optional |
| Invoice status「settled by credit」 | 全額 credit 後 status 可能仍係 issued/partial | Balance 正確 |
| Audit export > 5000 rows / retention policy | 未支援 pagination / purge | Limitation |
| Opening CSV control accounts | 固定 1100 / 2000；日期要 ISO | Limitation |
| OCR batch benchmark / 更好中文 OCR | 未做 | Future |
| PDF input OCR | 未保證 | Future |

### 3.2 WhatsApp / 日常操作限制

- 所有相片會先入 AR receipt OCR；支出單會回 `Receipt needs review...`，要再補一句 `支出 ...` 文字。**全自動分辨 AR/AP 要改 code。**
- `Receipt needs review...` 冇得獨立熄（除非停用整個 plugin）。
- `/leave` 只移除 ACL，唔可以真正退 WhatsApp group。
- Reminder scheduler 喺 gateway process；gateway 關機時 exact minute 會 miss；one-off catch-up 24h。
- Company selection 係 OpenClaw account global，唔係 per user/group。

### 3.3 Production / 多公司

| 未做 | 影響 |
|---|---|
| Roles enforcement | 未可以安全俾多個唔同權限嘅人用 |
| Multi-tenant onboarding | 未可以服務多間公司 |
| Per-company WhatsApp / Dropbox | 未可以一公司一號 |
| Official WhatsApp Cloud API | 商業用有合規風險 |
| Hosting / uptime / monitoring / SLA | 而家本地 Mac、loopback only |
| Backup restore drill | 有 backup，但未做定期 restore 演練 |
| Production security hardening | exec full trust、workspaceOnly；3 個 accepted warnings |
| Real company data / opening | 未 load；只有 LAC test data |
| Production Dropbox app | 而家用 test account `info@example.com` |

### 3.4 Pending verification

- **HSBC / Hang Seng 真實 CSV sample**：built-in adapters 係 best-effort；等 owner upload sample 後微調。
- 真實公司 chart / opening / bank accounts 未驗證。

---

## 4. 賣俾公司：Standard（config）vs Tailor-made（code）

| 項目 | Standard / config | Tailor-made / code |
|---|---|---|
| 公司名、BR、地址、電話、email | ✅ | — |
| Logo / PDF layout / terms | 用現有 template；換文字/銀行資料 ✅ | 完全 custom layout / 多語排版 = code |
| Chart of accounts | 加科目 ✅ | Parent-child、dimensions、budget = code |
| 支出分類（管理費/水費/BR…） | 加 account + mapping ✅ | 自動分類、AI 判斷 = code |
| Bank details / FPS | ✅ | — |
| Opening balances | CSV import ✅ | 特殊 mapping / 自動 migration = code |
| 用戶 / ACL | Owner/admin/allowlist ✅ | Roles matrix、SSO、2FA = code (Track B) |
| WhatsApp | 一個 account、manual setup ✅ | 一公司一號、自動 onboarding = code (Track B) |
| Dropbox | 一個 account/root ✅ | Per-company production app = code/ops |
| Bank CSV | 內建 adapter / custom mapping ✅ | 新 bank parser、preamble、API = code |
| Reports | 現有標準報表 ✅ | Cash flow、custom report builder = code |
| PDF documents | Quote/Invoice/Bill/Receipt/CN ✅ | 其他文件（PO、delivery note、statement）= code |
| Integrations | — | Shopify / Stripe / PayMe / bank API / e-invoicing = code |
| Payroll / MPF | — | New phase |
| Multi-currency | — | New phase |
| Inventory / project / department | — | New phase |
| Web dashboard / API | — | New phase |
| Hosting / monitoring | Local Mac ✅ | Cloud VPS / SLA = ops + code |

---

## 5. 每間公司要問嘅問題（Discovery checklist）

### A. 公司 / 會計基礎

1. 公司法定名稱、BR number、地址、電話、email、logo？
2. Fiscal year 幾月開始？（1 月？4 月？）
3. 用 accrual 定 cash basis？香港 SME 一般 accrual。
4. 用邊個 chart of accounts？有冇現成 Excel / 會計師提供嘅表？
5. 需唔需要 multi-currency？需唔需要 VAT？（香港通常冇）
6. 公司有幾多間？每間要唔要獨立 WhatsApp / Dropbox？
7. 需唔需要 payroll / MPF / 僱主報稅表？（未支援，要報價）
8. 需唔需要存貨、project、department、budget？（未支援）

### B. 收入 / 報價 / 發票

1. 有冇 quotation 流程？要唔要版本、accept、watermark？
2. 發票係一次性定 recurring？有冇 deposit / partial payment？
3. 發票號碼格式？有冇現有 sequence 要跟？
4. 需唔需要 credit note / refund？退款流程？
5. 客戶名單、terms、due date 習慣？
6. 需唔需要 statement of account / dunning reminder？
7. PDF 要唔要 logo、顏色、簽名、條款、銀行資料？

### C. 支出 / Supplier bills

1. 支出種類：租金、管理費、水費、電費、BR、消防、清潔、差餉、專業費、其他？
2. 每種支出要唔要獨立 P&L line？有冇現成 account code？
3. 供應商名單？有冇 supplier bill no / due date？
4. 有冇 purchase order / delivery note / expense claim？
5. 支出單通常係相片、PDF、email、紙本？中文/英文/手寫？
6. 邊個可以 upload / approve 支出？
7. 有冇 credit card / petty cash / cash expense？

### D. 收款 / 付款 / 銀行

1. 用邊間銀行？（HSBC / Hang Seng / 其他）
2. 有冇 CSV / PDF bank statement？可以俾 sample 嗎？
3. 有幾多個 bank account？要唔要分 account code？
4. 收款方式：FPS / bank transfer / cheque / cash / credit card / PayMe / Stripe？
5. 邊個負責對數？幾時做 bank reconciliation？
6. 月結幾時做？要唔要 bank reconciliation gate？
7. 有冇 opening AR/AP？有冇 aging？
8. 需唔需要多過一個 bank account per company？

### E. WhatsApp / 收據 / OCR

1. 用邊個 WhatsApp 號碼？公司號定個人號？
2. 有幾多人用？邊個係 owner / admin / 普通 user？
3. 會唔會用 group？邊個 group 要 authorize？
4. 收據／過數紙通常係咩格式？銀行 screenshot / FPS / cheque / 供應商 invoice？
5. 中文 / 英文 / 手寫？需唔需要 OCR 中文？
6. 邊個可以 upload 收據？邊個可以回 YES confirm？
7. 要唔要自動分類支出？定接受「upload 相 + 打一句分類」？
8. 要唔要 reminder / news？幾點、咩主題？

### F. Dropbox / 儲存

1. 用唔用 Dropbox？邊個 account？
2. App Folder 定 Full Dropbox？
3. 邊個擁有 folder？要唔要 per-company 分開？
4. 原檔／PDF 要保存幾多年？
5. Backup / restore 要求？邊個保管 encryption key？
6. 用唔用 Google Drive / OneDrive？（未支援，要 code）

### G. 用戶 / 權限 / 審批

1. 有幾多人用？角色：owner / company_admin / accountant / viewer / auditor？
2. 邊個可以開單、post journal、confirm payment、close month、close year？
3. 要唔要 segregation of duties / 兩級審批？
4. 要唔要每個 user 只睇自己公司？
5. 要唔要 SSO / 2FA？（未支援）
6. Auditor 要唔要 read-only access / audit export？

### H. 報表 / 審計

1. 每月／每年要咩報表？P&L、Balance Sheet、Trial Balance、Cashbook、AR/AP aging、General Journal？
2. 要唔要 comparative（今期 vs 上期 / 上年）？
3. 要唔要 cash flow statement / budget vs actual / departmental P&L？（未支援）
4. 審計要 CSV / PDF / audit trail？要幾多年？
5. 要唔要 month-end / year-end checklist？
6. 要唔要 bank reconciliation report / unmatched list？
7. 要唔要稅務 / 利得稅報表？（未支援）

### I. 數據遷移 / Onboarding

1. 而家用咩系統？Xero / QuickBooks / Excel / 人手？
2. 可以 export 咩格式？Chart of accounts、customers、suppliers、open invoices/bills、opening TB？
3. Cut-over date 幾時？Opening date？
4. 有幾多 historical documents 要 migrate？
5. 每月交易量大約幾多？相片幾多？
6. 邊個負責提供 data / 核對 opening？
7. 要唔要 parallel run？幾耐？

### J. 營運 / 合規 / 商業

1. 邊個實際操作 bot？要唔要培訓？
2. 語言：廣東話 / 英文 / 中文？
3. Support hours / SLA？出事邊個負責？
4. Hosting：本地 Mac 定 cloud VPS？有冇 data residency 要求？
5. PDPO / GDPR / data processing agreement？
6. WhatsApp 用 WhatsApp Web 定 official Cloud API？有冇 Meta Business 驗證？
7. Budget / pricing model？Setup fee + monthly？
8. 有冇其他 integration 要求？（Shopify、Stripe、PayMe、銀行 API、e-invoicing）
9. 客製化 scope / timeline / acceptance criteria？
10. 需唔需要 white-label / 自己 branding？

---

## 6. 建議 onboarding 流程

1. **Discovery call**：用 §5 checklist 問齊；分清 standard vs tailor-made。
2. **Sample data**：攞 chart of accounts、opening TB、AR/AP、bank CSV、幾張单据 sample。
3. **Config**：開公司、chart、expense categories、bank details、WhatsApp、Dropbox。
4. **Migration**：opening CSV import → confirm；historical documents 放 Dropbox。
5. **Pilot**：一個月 live，對數、月結、檢查 reports。
6. **Sign-off**：acceptance criteria、training、support handover。

---

## 7. 下一步

- **Owner approval**：Track A M1–M5 已完成，等驗收。
- **Pending**：HSBC / Hang Seng 真實 CSV sample；真實公司 onboarding。
- **Track B**（如賣 SaaS）：roles、multi-tenant、per-company WhatsApp/Dropbox、official Cloud API、production hosting。
- **Tailor-made backlog**：按每間公司 discovery 結果報價。
