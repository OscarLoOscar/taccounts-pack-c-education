# AI 入貨 / 庫存（入庫單 · 進貨單）— INVENTORY

- Date: 2026-12-24
- Scope: AI 批發系統 — 影相入貨（WhatsApp / CLI）→ AI 識別手寫送貨單 → 產品配對 → 單位換算 → YES 確認 → 進貨單 PDF → 庫存台帳 + 供應商帳單（Dr 1300 存貨 / Cr 2000 應付）。
- Migration: `src/db/migrations/company/018_inventory.sql`（新增 `1300 Inventory 存貨` 科目 + 7 張表）。

## 1. 資料表

| Table | 用途 |
|---|---|
| `products` | 產品主檔：SKU（例：`A0016`）、名稱（底層貨品，例：肥牛仔片）、計量單位、預設成本、**最近來貨價**（`last_cost_cents`，每 base unit） |
| `product_aliases` | AI 文字別名 → 產品（例：美國肥牛片 / 澳洲肥牛片 → 肥牛仔片）；人手對應後會自動學習 |
| `product_units` | 每產品自訂換算（例：`1 箱 = 12 盒`）→ base unit |
| `goods_receipts` | 入庫單 / 進貨單 header（狀態 `draft` → `posted`），文件編號 `HKCN0008/26` 格式 |
| `goods_receipt_items` | 明細：AI 原文、產品、數量、單位、換算數（`base_qty`）、成本、小計、庫存快照（`stock_before`） |
| `stock_balances` | 目前庫存（base unit）+ 最近成本 |
| `stock_movements` | 庫存台帳（`in` / `out` / `adjustment`，ref = goods_receipt / invoice / adjustment） |

## 2. 規則（business decisions）

1. **成本 = 最近來貨價（latest purchase price）**：每次入庫（`direction = in`）嘅單位成本會更新產品 `last_cost_cents`（以 base unit 儲存）。下次入貨自動用最新成本估價。
2. **單位換算**：
   - 標準重量：`1 斤 = 0.6048 kg`、`1 磅 (lb) = 0.4536 kg`、`1 kg = 1 kg`、`1 克 (g) = 0.001 kg`。
   - 每產品自訂：`product_units`（例 `1 箱 = 12 盒`）。
   - 對唔到換算 → 該行 `match_status = needs_review`，必須人手設定先可以 confirm。
3. **文件編號**：`HKCN` + 4 位年度流水 + `/` + 2 位年份，例 `HKCN0008/26`（2026 年第 8 張）。每年重新由 `HKCN0001/YY` 開始。
4. **確認入庫（confirm）一個 transaction 內做齊**：
   - 分配 `HKCN####/YY`；
   - 每行寫 `stock_movements` (`in`) + 更新 `stock_balances`；
   - 自動建立供應商帳單（`bills` / `bill_items`，account = `1300`）；
   - 自動分錄：**Dr 1300 Inventory 存貨 / Cr 2000 Accounts Payable 應付帳款**（`source_type = goods_receipt`）。
   - 總額 = 0（全部貨品都未有成本）時照樣入庫，但唔會出帳單／分錄。
5. **未配對產品 / 換算失敗** → confirm 會被擋，錯誤會列明邊行要處理。人手用 `set-item` 或 WhatsApp 修改模板對應後，AI 原文會學做 alias，下次自動配對。
6. **銷售／開單自動扣庫存**（M3 — 已實作）：`invoice issue`（包括 `invoice issue-version`）時，invoice 行描述配對到產品（名 / SKU / alias）就自動寫 `out` movement（`ref_type = invoice`）＋ 分錄 **Dr 5000 Cost of Sales / Cr 1300 Inventory**（成本用最近來貨價）。賣到負庫存會照扣，但 `invoice.issue` audit 會記低 `stock_movements` / `cogs_cents`，`deductStockForInvoice` 會回傳 warning。`invoice void` 會自動還原庫存（`ref_type = invoice_void` adjustment，唔改最近來貨價）＋ 沖銷 COGS 分錄（`source_type = reversal`），重複 void 唔會重複還原。

## 3. CLI（`./bin/acc`；中文別名可混用）

```bash
# 產品主檔
./bin/acc 產品 新增 --company TEST01 --sku A0016 --name 肥牛仔片 --unit kg --cost 12.50 \
  --alias 美國肥牛片 --alias 澳洲肥牛片 --conv 箱=12
./bin/acc 產品 清單 --company TEST01
./bin/acc 產品 睇 --company TEST01 --sku A0016
./bin/acc 產品 修改 --company TEST01 --sku A0016 --alias 巴西肥牛片
./bin/acc 產品 換算 --company TEST01 --sku A0013 --unit 箱 --factor 12

# 入貨（AI intake → 核對 → 確認）
./bin/acc 入貨 接收 --company TEST01 --file ./photo.jpg        # 經 Ollama qwen3-vl:8b-instruct
./bin/acc 入貨 接收 --company TEST01 --extract ./extract.json   # 跳過 OCR（重播 / 測試）
./bin/acc 入貨 睇 --company TEST01 --id grn_xxx
./bin/acc 入貨 改 --company TEST01 --id grn_xxx --line 4 --product A0016
./bin/acc 入貨 改 --company TEST01 --id grn_xxx --line 1 --qty 2 --unit 箱
./bin/acc 入貨 更正 --company TEST01 --id grn_xxx --text "修改 / 牛腱肉 8盒 / 美國肥牛片 4盒 / 日期 2026-10-31"
./bin/acc 入貨 確認 --company TEST01 --id grn_xxx --supplier "Ec trading"
./bin/acc 入貨 列印 --company TEST01 --id HKCN0001/26        # 進貨單 PDF

# 庫存
./bin/acc 庫存 清單 --company TEST01
./bin/acc 庫存 睇 --company TEST01 --sku A0016
./bin/acc 庫存 紀錄 --company TEST01 --sku A0016
./bin/acc 庫存 調整 --company TEST01 --sku A0011 --qty 10 --note 期初
```

所有指令支援 `--json`。

## 4. WhatsApp 流程（M2 — 已實作）

1. 老闆／admin 傳送相片 + caption **「入貨」**（或 入倉 / 入庫）。
2. Bot 呼叫 `acc goods-receipt intake --file <path>` → 回覆確認卡：
   ```
   供應商: <若有>
   入倉日期: 2026-10-31
   產品信息:
   牛腱肉 8盒
   牛高膏 6盒
   爽肉 4kg
   美國肥牛片 4kg

   請確認信息是否正確，正確回覆 yes，非正確請按照模板重新修改發送，謝謝您的配合
   ```
3. 回覆 **yes** → 如未有供應商，Bot 問「供應商」→ 輸入（例 `Ec trading`）→ confirm → 自動生成 PDF 並發回 WhatsApp。
4. 修改模板（任何時候 draft 未 confirm）：`修改 / 牛腱肉 8盒 / 美國肥牛片 4盒 / 日期 2026-10-31 / 供應商 Ec trading`
5. 實作位置：`src/bridge/router/lib/goods-receipt-commands.mjs`（狀態 = `$LOBSTER_BRIDGE_HOME/accounting/goods-receipt-state.json`，15 分鐘 TTL；photo caption 入貨 → `acc goods-receipt intake`；YES → 問供應商 → `acc goods-receipt confirm` → `acc goods-receipt pdf` → 回覆 PDF 路徑俾 `message_sending` 攔截並以 WhatsApp 文件發出）。DM 只限 owner；已綁定公司群組內 admin 亦可。
6. **注意（Ollama 提醒）**：此開發機目前**沒有安裝／啟動 Ollama**。`入貨` 相片 OCR 需要本機 Ollama + `qwen3-vl:8b-instruct`：
   ```bash
   ollama serve
   ollama pull qwen3-vl:8b-instruct
   ```
   未啟動時 Bot 會回覆提示（`OcrUnavailableError`），唔會 crash；所有測試用注入 OCR / `--extract` JSON，唔需要真 Ollama。

## 5. 後台 Web（M3 — 已實作）

```bash
./bin/acc 後台 --company TEST01 --port 8787        # 或者 acc web --company ...
# open http://127.0.0.1:8787/goods-receipts
```

- 只綁 `127.0.0.1`（loopback），暫時冇登入 auth — **唔好直接 expose 出公網**（要就加 reverse proxy + auth）。
- `/goods-receipts`：入庫單清單（編號、狀態、入庫日期、供應商、數量、總額、來源）。
- `/goods-receipts/:id`：入庫單頁（對應片入面後台）：
  - Header：供應商、經手人、操作人、發票日期、入庫日期、備註（draft 可改）。
  - 明細表：AI 入貨原文、產品（SKU，dropdown 可人手配對，會學習 alias）、匹配狀態、數量、單位、**自動換算數**、**庫存**、成本 HKD、折扣 %、小計；每行可更新／刪除；可新增行（可留空成本用最近來貨價）。
  - 確認入庫（填供應商）→ 分配 HKCN 號、入庫存、出 supplier bill + 分錄，跳轉到 posted 頁。
  - Posted 頁：顯示進貨單號、供應商帳單號、分錄號、下載進貨單 PDF（`/goods-receipts/:id/pdf`，即時 render）。
- `/products`：產品主檔列表 + 新增；`/products/:sku`：改名的、成本、別名、換算（例 箱=12）、啟停用。
- `/stock`：目前庫存（數量、最近來貨價、存貨值）＋ 最近庫存變動。
- 測試：`tests/inventory-web.test.ts`（真 HTTP server + fetch：list / detail / header / 行編輯 / 新增刪除 / 確認 / products / stock / 錯誤 redirect）。
