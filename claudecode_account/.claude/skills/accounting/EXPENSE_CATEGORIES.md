# 支出分類（AP / Supplier Bills）

用途：龍蝦會計 WhatsApp bot 收到供應商發票、帳單、demand note、收據等
**支出文件**時，用呢個表將文件分類去 6xxx 支出科目。呢個表係唯一分類來源；
唔好靠猜，亦唔好默認入 6900。

Last updated: 2026-11-24

## 分類對照表

| 分類 | Account | Name EN | Name ZH | 判斷關鍵字／例子 | 備註 |
|---|---|---|---|---|---|
| 租金 | 6000 | Rent | 租金 | 租金, rent, demand note, 恒安, Everon | 用服務期第一日做 bill date |
| 管理費 | 6010 | Management Fee | 管理費 | 管理費, management fee, 物業管理 | |
| 水費 | 6020 | Water | 水費 | 水費, 屈臣氏, Watsons Water, 蒸餾水 | |
| 電費 | 6030 | Electricity | 電費 | 電費, 中電, CLP, electricity | 只入今期電費，上期結餘唔好重複計 |
| 商業登記 | 6040 | Business Registration | 商業登記費 | BR, 商業登記, business registration | |
| 消防／維修 | 6060 | Fire Services & Repair | 消防及維修 | 消防, fire service, 工程, 緊急燈, 出口牌, 警報, 維修 | |
| 清潔 | 6070 | Cleaning | 清潔 | 清潔, cleaning | |
| 差餉／地租 | 6080 | Rates & Government Rent | 差餉及地租 | 差餉, 地租, rates, government rent | |
| 其他 | 6900 | Other Expenses | 其他費用 | 以上全部唔中 | **先問 owner，唔好靜默用** |
| 水電費（舊） | 6200 | Utilities | 水電費 | 舊資料 | 新單用水費 6020／電費 6030 |

## 分類規則

1. 一張單可以拆多行，每行一個科目（例如租金＋管理費分開）。
2. 分類以呢個表為準；關鍵字唔中，或者文件有兩個可能分類，**先問 owner**。
3. 新分類做法（唔使改 code）：
   - 揀下一個 free 6xxx code（6010–6099；現時 6050、6090 未用）。
   - 喺公司 DB `accounts` 加一 row（type=`expense`, normal_balance=`debit`）。
   - 喺呢個表加一行，寫明關鍵字。
   - 由 owner 確認後才使用。
4. `6900 Other Expenses` 只做最後 fallback，唔可以代替分類。
5. `6200 Utilities` 只保留舊數；新交易唔再用。

## WhatsApp 輸入格式

一張單一對 message，先上傳相片，再補一句：

```
支出 <分類> <供應商> <金額> <日期> [供應商單號]
```

例子：

```
支出 水費 屈臣氏蒸餾水 100.00 2026-01-15 12345678
支出 電費 中電 200.00 2026-02-15 11111-22222-3
支出 消防維修 威尼斯消防工程 500.00 2026-03-15 000123
支出 租金 恒安投資 1000.00 2026-01-01 00000001/00000002
```

相片上傳後，image hook 會自動存 Dropbox 並產生 `needs_review` ingest；
hook 回覆的 `Receipt needs review...` 係預期行為，代表冇 post 收款，可以忽略。

## 入帳流程（詳見 SKILL.md）

1. 用最新 `needs_review` ingest 做原檔來源：
   ```
   acc receipt list --company <COMPANY> --status needs_review --json
   acc receipt show --company <COMPANY> --id <ingest-id> --json
   ```
2. 對金額：`extracted_json.amount_cents` vs 用戶文字；唔一致就問。
3. 用上表 map 去 account code。
4. Build bill line，description 加 `（OCR rin_...）` 做 audit link。
5. **先出 preview，等 YES**，然後：
   ```
   acc bill create --company <COMPANY> --supplier "<supplier>" \
     --date YYYY-MM-DD [--due YYYY-MM-DD] --bill-no "<supplier-ref>" \
     --item "<description>（OCR <ingest-id>）|1|<amount>|<account-code>"
   ```
6. 文件已標明 PAID（例如恒安收據）：bill 之後再做
   ```
   acc payment record --company <COMPANY> --direction out \
     --party "<supplier>" --date YYYY-MM-DD --amount <amount> \
     --bill <BILL-number>:<amount> --method bank --ref "<bank-ref>"
   ```

## 會計政策

- **租金**：用服務期第一日做 bill date（例如 2026-07 租金 → 2026-07-01）。
- **水電**：用單據日期做 bill date。
- **有上期結餘的單**（例如中電）：只入今期費用；上期如果已入過，唔好再加。
  如果上期未入過，先問 owner，唔好直接將應繳總額當今期費用。
- **已付款單**：bill + payment out，令 AP 歸零；保留 bank reference。
- **OCR 分歧**：以用戶輸入文字為準；OCR 只用嚟存原檔同做 audit reference。
- **一張單一對 message**：避免多張 `needs_review` 亂配對。

## Audit

- 原檔：Dropbox `/companies/<COMPANY>/inbox/...`，`documents` 有 SHA-256，
  `receipt_ingests` 有 OCR JSON／raw text。
- 帳：`bills.supplier_bill_no`（供應商單號）＋內部 `BILL-YYYYMMDD-##`。
- Link：bill line description 內的 `rin_...` 可以由 BILL 追返原檔。
- 月結：`acc report pnl`（分類總數）、`acc bill list` / `acc bill show`、
  `acc report ap-aging`、`acc report cashbook --account 1010`。

## 已確認樣本（2026-11-24）

| 文件 | 分類 → Account | 金額 | 備註 |
|---|---|---|---|
| 屈臣氏蒸餾水 12345678（15-01-2026） | 水費 → 6020 | HK$100.00 | 未付；14 日數期 |
| 中電 11111-22222-3（15-02-2026） | 電費 → 6030 | HK$200.00 | 應繳 $400 含上期 $200；只入今期 |
| 威尼斯消防 000123（15-03-2026） | 消防／維修 → 6060 | HK$500（手寫待確認） | |
| 恒安 00000001/00000002（2026-01 租金） | 租金 → 6000 | HK$1,000.00 | 已付；bill + payment out |
