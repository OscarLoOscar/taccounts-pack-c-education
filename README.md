# Pack C — 教育／課程管理（TAccounts 產品線 C）

Base：Core T1（commit `d600230`，同 `core/` 相同）＋ 教育行業模組。
一句講：**學生報讀 → 每月／每期自動出學費單 PDF → 家長 WhatsApp 傳入收據相片 → OCR 核對 → 確認出收據 PDF＋入帳 → 催繳／家長對帳單。**

## 目標客戶
補習社、琴行、興趣班、教育中心、幼稚園／學前機構。

## ECST Instagram 對應 Reels（https://www.instagram.com/ecst.erp/）
- T2：#56 AI 課程管理：學費單及收據核對、#87 AI 課程管理：學費及發票自動化
- T5：#100 課堂管理：學生家長網站及導師 App（已做基本課堂管理：點名／請假／補堂／通知；家長網站及導師 App 未做）

## 系統組成：邊個做乜（What to use）

| 目錄 | 角色 | 幾時用 |
|---|---|---|
| `education-bot/`（原 `claudecode_account`） | WhatsApp bot／CLI／SQLite：學生、家長、導師、課程、班別、報讀、學費單、收據核對、催繳、點名、請假、補堂、PDF | 日常行政＋WhatsApp 收相／通知 |
| `education-cloud/`（原 `TAccount_J`） | Next.js 雲端：Student / Guardian / Tutor / Course / CourseClass / ClassSchedule / Enrollment / TuitionInvoice / TuitionReceipt / AttendanceRecord / MakeupLesson、tRPC、整合 API、PDF（學費單／家長對帳單／時間表） | 多公司雲端、批核、整合 API |

**功能 → 用邊個：**
- 學生／家長／導師／課程／班別／時間表主檔 → `education-bot` CLI（`./bin/acc education …`）＋ WhatsApp，或 `education-cloud` tRPC／整合 API
- 學費單自動化（recurring：每月／每期 quote → invoice → PDF）→ bot `acc education tuition generate --period YYYY-MM --pdf`
- 收據核對（家長相片 → OCR → 配對 → 確認 → 收據 PDF＋入帳 Dr Bank/Cr AR）→ bot WhatsApp（caption「學費收據」）＋ CLI `acc education receipt ingest|confirm`
- 催繳／家長對帳單 → bot `acc education reminder …`、`acc education statement parent …`
- 課堂：點名／請假／補堂／上堂提醒 → bot `acc education attendance|leave|makeup …`＋WhatsApp

## 點樣用（How to use）

### 1) 安裝
```bash
cd education-bot
npm ci
cp .env.example .env
./bin/acc doctor && ./bin/acc init
./bin/acc company create --code SCH --name "ABC 教育中心" --fiscal-year-start 2027-01-01

cd ../education-cloud
npm ci
npx prisma generate
cp .env.production.example .env
npx prisma migrate deploy
npm run dev        # http://localhost:3000
```

### 2) 主檔＋報讀（ECST #87）
```bash
./bin/acc education student add --company SCH --name "陳小明" \
  --guardian-name "陳太" --guardian-phone 91234567 --relationship "母親"
./bin/acc education tutor add --company SCH --name "Miss Chan"
./bin/acc education course add --company SCH --name "小學數學" --fee 1200 --plan monthly --account 4100
./bin/acc education class add --company SCH --course <課程> --name "P4 數學 A 班" \
  --tutor <導師> --schedule "1 16:00-17:00,3 16:00-17:00"
./bin/acc education enrollment enroll --company SCH --student <學生> \
  --course <課程> --class <班別> --plan monthly --billing-day 1
```
（中文 alias 亦可：`./bin/acc 學生 新增 …`、`./bin/acc 課程 新增 …`、`./bin/acc 班別 新增 …`、`./bin/acc 報讀 …`）

### 3) 學費單自動化（ECST #87）
```bash
./bin/acc education tuition generate --company SCH --period 2027-01 --pdf
./bin/acc education tuition list --company SCH --period 2027-01
# → 每張報讀自動出學費發票 PDF（報價 → 接受 → 發票），Dr 1120 應收 / Cr 收入
```
WhatsApp：`/學費 出單 2027-01`、`/學費 清單 2027-01`、`/學費 睇 <發票號>`。

### 4) 收據核對（ECST #56）
WhatsApp：家長傳入數紙／收據相片，caption 打 **「學費收據」** → 系統 OCR → 自動配對學生／學費單 →
```
/收據核對 清單
/收據核對 確認 <編號>        # 入帳 Dr Bank / Cr AR＋出收據 PDF
/收據核對 配單 <編號> <發票號>  # 人手配對
/收據核對 拒絕 <編號>
```
CLI 一樣得：
```bash
./bin/acc education receipt ingest --company SCH --file 收據.jpg
./bin/acc education receipt list --company SCH --status pending
./bin/acc education receipt confirm --company SCH --id <id> --pdf --notify
```
重複相片（SHA-256 相同）會自動擋；超額付款會被拒。

### 5) 催繳＋家長對帳單
```bash
./bin/acc education reminder due --company SCH          # 未交學費清單
./bin/acc education reminder queue --company SCH        # 排隊 WhatsApp 催繳（重複唔會再發）
./bin/acc education statement parent --company SCH --party "陳小明" --month 2027-01
# → 家長月結對帳單 PDF（學費發票、收據、學生、出席）
```
WhatsApp：`/學費 催繳`、`/學費 提醒`、`/家長對帳單 <學生> 2027-01`、`/家長通知 清單`。

### 6) 課堂管理（ECST #100 基本部分）
```bash
./bin/acc education attendance roll --company SCH --class <班別> --date 2027-01-05 \
  --entry "S001:present" --entry "S002:absent"
./bin/acc education attendance summary --company SCH --student <學生>
./bin/acc education leave record --company SCH --enrollment <報讀> --date 2027-01-07 --reason 病假
./bin/acc education makeup schedule --company SCH --enrollment <報讀> --original 2027-01-07 --makeup 2027-01-12
./bin/acc education makeup complete --company SCH --id <補堂id>
./bin/acc education makeup remind-class --company SCH --class <班別> --date 2027-01-05 --queue
./bin/acc education timetable pdf --company SCH --class <班別>
```
WhatsApp：`/點名 <班別> 2027-01-05 S001:present S002:absent`、`/請假 …`、`/補堂 安排 …`、`/時間表 <班別>`。

### 7) 雲端整合 API（`education-cloud`）
`POST/GET /api/integration/v1/education/students`、`POST education/enrollments`、`POST/GET education/tuition-invoices`、`POST education/receipts`、`POST education/receipts/:id/confirm`；
tRPC `education.*` 有齊 tutors／courses／classes／attendance。

## 功能對照（ECST 題目 → 用乜 → 輸出）
| ECST | 題目 | 用乜 | 輸出 |
|---|---|---|---|
| #87 | AI 課程管理：學費及發票自動化 | `acc education tuition generate --period … --pdf`；`/學費 出單` | 學費單／發票 PDF（入帳） |
| #56 | AI 課程管理：學費單及收據核對 | WhatsApp 相片 caption「學費收據」→ `/收據核對 確認`；`acc education receipt ingest/confirm` | 收據 PDF＋入帳 |
| #100 | 課堂管理（基本） | `attendance roll/summary`、`leave record`、`makeup schedule/complete`、`remind-class --queue`、`timetable pdf` | 出席紀錄、補堂、時間表 PDF、家長通知 |
| （附加） | 催繳／家長對帳單 | `reminder due|queue`、`statement parent` | 催繳文字、家長對帳單 PDF |

## 鐵律
- Σ Debit = Σ Credit；所有正式分錄經 `education-cloud/src/server/services/posting.ts` 的 `postEntry()`（學費發票 Dr 1120 / Cr 收入；收據 Dr 1102 / Cr 1120）。
- 報表用快照增量，禁止全表 SUM；新表必有 `companyId`；關鍵操作寫 audit log。
- 唔好 commit `.env`、本地 DB、node_modules。

## 已知限制
- 家長網站／導師手機 App（#100 stretch）未做。
- `education-cloud` 冇 DB-backed 自動測試（只有 tsc／lint／build／PDF smoke）；核心邏輯測試喺 `education-bot`。
- 生產環境 OCR 依賴現有 Ollama 模型；WhatsApp 通知 outbox 排程每 5 分鐘 poll active company。

## 驗證
- `education-bot/`：`npm test`（243 pass = 232 Core + 11 Pack C）、`npm run typecheck`
- `education-cloud/`：`npx tsc --noEmit`、`npm run lint`、`npm run build`、`npm run test:pdf`（14 模板）
