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
| `education-cloud/`（原 `TAccount_J`） | Next.js + PostgreSQL：學生、家長、導師、課程、班別、時間表、報讀、學費單、收據、點名、請假、補堂。教育規則以呢邊為準。 | 職員後台、整合 API、家長 WhatsApp 轉堂／過數紙 |
| `education-bot/`（原 `claudecode_account`） | WhatsApp bot／CLI。會計仍用 SQLite。教育寫入：已接 cloud 嘅指令行 Postgres；未接嘅職員指令仍寫 bot SQLite。 | WhatsApp 收相／通知；未切完嘅職員指令 |

**教育主庫係 `education-cloud` PostgreSQL。** 房只可以 `Room 1/2/3`、房必填、同房／同 teacher／同學生唔可以撞堂、操卷班、第幾堂、課題名、補堂次序、請假配額、學費單／收據入帳，全部以 cloud 為準。

**已改去 cloud Postgres 嘅 WhatsApp：**
- 家長過數紙／cap screen（caption「學費收據」「過數紙」等）→ bot OCR → `POST /api/integration/v1/education/receipts`（`autoConfirm: true`）。發票號／金額／人名對上就確認入帳，學費單轉 `PAID`。對唔上就 `NEEDS_REVIEW`，留職員後台。
- `/轉堂`、`/請假` → `POST education/leave`。記 `LEAVE` 之後自動補堂：原 teacher → 原 teacher 另一班 → 星期六日操卷班。排唔到就回覆請職員後台轉。
- 職員 `/補堂 安排` → `POST education/makeups`。日子唔喺建議入面會擋。
- `/課程 清單|新增` → `GET/POST education/courses`
- `/班別 清單|新增` → `GET/POST education/classes`。新增要房：`/班別 新增 <課程> <Room 1|Room 2|Room 3> <班名>`。空房／亂寫房名／撞堂由 cloud 擋。
- `/點名`、`/點名 清單`、`/點名 統計` → `POST/GET education/attendance`。點名 `leave` 會行 cloud 請假配額同自動補堂。
- `/收據核對 清單|確認|配單|拒絕` → cloud receipts API
- `/學生` `/報讀` `/導師` `/學費` `/補堂 清單|完成|取消` `/時間表` `/家長對帳單` `/家長通知` `/教育 上堂提醒` → cloud

Bot 要設 `EDUCATION_CLOUD_URL`、`EDUCATION_CLOUD_KEY_ID`、`EDUCATION_CLOUD_SECRET`（見 `education-bot/.env.example`）。WhatsApp 教育指令唔再寫 bot SQLite。

### 收據圖：Dropbox vs Postgres

Cloud `.env` 未有 Dropbox token，收據圖暫時留 Postgres `sourceContent`。有 token 就會改存 `/companies/<code>/education/receipts/<sha>.jpg`，DB 只留 path。

Cloud 讀 `DROPBOX_CLIENT_ID` + `DROPBOX_REFRESH_TOKEN`（`education-cloud/src/lib/dropbox.ts`）。兩個都有先當已設定。上載失敗會 fallback 留 bytes，唔會令收據入帳失敗。文字欄（金額、發票號、狀態、配對）一直喺 PostgreSQL。

### WhatsApp 已停用嘅舊會計指令

`/報價` `/發票` `/收據`（會計收據）、`/上載` `/入數`、`/分錄` `/報表` `/月結`、`/公司` 改名／銀行：WhatsApp 會回覆改用 education-cloud dashboard。功能仍喺 cloud 同 `./bin/acc` CLI。

CLI `./bin/acc education …` 仍然寫 bot SQLite，只作本機／測試；WhatsApp 教育指令行 cloud。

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

## Bot 指令一覽（`education-bot`）

`education-bot` 有兩個入口：**WhatsApp bridge**（`npm run bridge`／`./bin/bridge`）同 **CLI `./bin/acc`**（`src/cli/index.ts`）。
以下係現時工作區實作嘅完整指令同用法。

### WhatsApp 指令（`src/bridge/router`）

- 指令前面有冇 `/` 都得；`/說明`、`/說明 全部`、`/commands` 睇 help。
- **教育指令**需要環境變數 `EDUCATION_CLOUD_URL`、`EDUCATION_CLOUD_KEY_ID`、`EDUCATION_CLOUD_SECRET`（見 `.env.example`）：會經 integration API（Bearer + HMAC）寫入 **`education-cloud` PostgreSQL**；未設定會回覆「教育指令要設定 … 資料以 cloud Postgres 為準」。
- 權限：家長（client）用影相／轉堂／請假／我的資料；職員指令需要 accountingAdmin／reportReader 等角色（`src/bridge/router/lib/roles.mjs`、`src/services/authorization.ts`）。
- 舊會計 WhatsApp 指令已停用（見最尾）。

#### 家長（client）指令

| 指令／用法 | 做乜（去邊） |
|---|---|
| 影相／傳圖，caption 打「學費收據」「過數紙」「收據核對」「學費入數」「交學費」或 `tuition receipt` | bot OCR（Tesseract／Ollama）→ `POST /api/integration/v1/education/receipts`（`autoConfirm: true`，帶原圖＋sha256）：對上發票號／金額／人名就自動確認入帳，學費單轉 `PAID`／`PARTIAL`；對唔上留 `NEEDS_REVIEW` 喺職員後台 |
| `/轉堂 <YYYY-MM-DD> [報讀編號]`（＝`/請假 <日期> [報讀編號]`） | `POST education/leave`：記 `LEAVE`（行請假配額）＋自動補堂（原 teacher → 原 teacher 另一班 → 星期六日操卷班）；排唔到會回覆叫職員後台轉 |
| `/我的資料`、`/說明`、`/接受 <邀請碼>` | 顯示自己資料／精簡 help／接受邀請 |
| `/提醒 <日期> <時間> <事項>`（例：`/提醒 9-Mar-2027 10:00 開會`、`/提醒 每日 09:00 飲水`、`/提醒 每週 週一 09:00 開會`） | 建立提醒 |
| `/提醒 清單`、`/提醒 刪除 <編號>` | 睇／刪除提醒 |
| `/自動出單 私訊 開｜關 [編號]` | 自己收唔收 recurring invoice 副本（新增／清單／執行／暫停由會計／ITE 處理） |

#### 職員（教育中心）指令

| 指令／用法 | 做乜（去邊） |
|---|---|
| `/教育 說明` | 教育指令 help |
| `/學費 清單 [YYYY-MM]` | 學費單清單（cloud `GET education/tuition-invoices`） |
| `/學費 出單 YYYY-MM` | 一次過為所有 ACTIVE 報讀產生該期學費單（`POST education/tuition-invoices/batch`），自動入帳＋PDF |
| `/學費 睇 <發票號>` | 學費單詳情＋PDF |
| `/學費 催繳`、`/學費 提醒` | 未交學費清單／排隊 WhatsApp 催繳通知（重複唔會再發） |
| `/收據核對 清單 [狀態]` | 收據清單（cloud `GET education/receipts`） |
| `/收據核對 確認 <編號>` | 確認收據：入帳（Dr Bank／Cr AR）＋收據 PDF（`POST education/receipts/:id/confirm`） |
| `/收據核對 配單 <編號> <發票號>` | 人手配對收據至學費單（`POST education/receipts/:id/attach`） |
| `/收據核對 拒絕 <編號>` | 拒絕收據（不入帳，`POST education/receipts/:id/reject`） |
| `/點名 <班別> <YYYY-MM-DD> <學生:present｜absent｜late｜leave> ...` | 班別點名（`POST education/attendance`）；`leave` 會行 cloud 請假配額＋自動補堂 |
| `/點名 清單` | 出席紀錄（`GET education/attendance`） |
| `/點名 統計 <學生>` | 出席統計（`GET education/attendance/summary`） |
| `/補堂 安排 <報讀編號> <原堂日期> <補堂日期>` | 安排補堂（`POST education/makeups`）；日子唔喺建議名單會擋 |
| `/補堂 清單`、`/補堂 完成 <編號>`、`/補堂 取消 <編號>` | 補堂清單／完成（自動點名 makeup）／取消（`POST education/makeups/:id/complete｜cancel`） |
| `/學生 清單`、`/學生 新增 <學生名> [家長名] [電話]`、`/學生 睇 <學生編號或名>` | 學生主檔（`GET/POST education/students`） |
| `/導師 清單`、`/導師 新增 <名稱>` | 導師主檔（`GET/POST education/tutors`） |
| `/課程 清單`、`/課程 新增 <名稱> <每月學費>` | 課程（`GET/POST education/courses`） |
| `/班別 清單`、`/班別 新增 <課程> <Room 1｜Room 2｜Room 3> <班名>` | 班別（`GET/POST education/classes`）；房必填，空房／亂寫房名／撞堂由 cloud 擋 |
| `/報讀 <學生> <課程> [班別]` | 學生報讀（`POST education/enrollments`） |
| `/家長對帳單 <學生或家長> <YYYY-MM>` | 家長月結對帳單 PDF（cloud `GET education/statement-pdf`） |
| `/時間表 [班別]` | 班別月曆時間表 PDF（cloud `GET education/timetable-pdf`） |
| `/家長通知 清單 [狀態]`、`/家長通知 已發 <編號>` | 家長通知 outbox 清單／標記已發（`GET education/notifications`、`POST education/notifications/:id/sent`） |
| `/教育 上堂提醒 <班別> <YYYY-MM-DD>` | 排隊該班該日家長上堂提醒（`POST education/class-reminders`） |

#### 群組／權限／系統指令

| 指令／用法 | 做乜 |
|---|---|
| `/群組 綁定 <公司>`、`/群組 睇` | WhatsApp 群組 ↔ 公司綁定 |
| `/群組 職級 清單`、`/群組 職級 設定 <電話> <管理員｜會計｜檢視｜客戶>` | 群組範圍角色 |
| `/授權群組`、`/取消群組授權` | 群組授權開關 |
| `/授權 <號碼>`、`/封鎖`、`/名單`、`/我的資料` | 授權／封鎖／名單／自己資料 |
| `/公司 目前` | 顯示目前公司（改名／銀行等已改去 education-cloud） |
| `/狀態`、`/監察` | 系統狀態／備份監察 |
| `/說明`、`/說明 全部`、`/commands` | help |

#### 已停用嘅舊會計 WhatsApp 指令

`/報價`、`/發票`、`/收據`（會計收據）、`/上載`、`/入數`、`/分錄`、`/報表`、`/月結`、`/公司` 改名／銀行 → 會回覆「請用 education-cloud dashboard」；功能仍保留喺 cloud UI 同 `./bin/acc` CLI。

#### WhatsApp 注意

- 生產環境 OCR 依賴本機 Ollama 模型（Tesseract + Ollama vision）；重複圖片以 SHA-256 擋。
- 群組內同 DM 都可用（`/我的資料` 會顯示 sender ID／phone／chat／channel）。
- 教育指令一律以 education-cloud PostgreSQL 為準；bot 自己 SQLite 只留俾 CLI／會計／舊資料。

### CLI `./bin/acc`（本地 SQLite；`acc <group> [<sub>] [--company <CODE>] [--json]`）

- 每個 group 用 `./bin/acc <group> --help` 睇 options；`./bin/acc commands`／`指令清單` 列晒所有指令。
- 中文命令同英文 alias 都收（`src/cli/command-names.ts`）。
- **注意：** CLI `./bin/acc education …` 仍然寫 **bot SQLite**（本機／測試用）；WhatsApp 教育指令就寫 **cloud PostgreSQL**。唯一例外：`./bin/acc education receipt cloud-ingest` 會 OCR 後寫 cloud。

#### 教育 CLI 指令（`education …`，本地 SQLite）

| Group | 指令／用法 | 做乜 |
|---|---|---|
| 學生 | `education student add --company <CODE> --name <名> [--name-en] [--dob YYYY-MM-DD] [--school] [--phone] [--email] [--notes] [--guardian-name] [--guardian-phone] [--guardian-email] [--relationship] [--json]`；`list [--status]`；`show --student <ref>`；`status --student <ref> --status active｜inactive｜graduated` | 學生主檔（可同時新增主要家長） |
| 家長 | `education guardian link --company <CODE> --student <ref> --guardian <ref> [--relationship] [--primary]` | 連結家長與學生 |
| 導師 | `education tutor add --company <CODE> --name <名> [--phone] [--email] [--speciality]`；`list` | 導師 |
| 課程 | `education course add --company <CODE> --name <名> --fee <HKD> [--code] [--plan per_lesson｜monthly｜per_term] [--lessons-per-term] [--term-name] [--discount-type none｜percent｜fixed] [--discount-value] [--account 4100] [--description] [--subject]`；`list [--status]` | 課程／收費計劃 |
| 班別 | `education class add --company <CODE> --course <ref> --name <班名> [--code] [--tutor <ref>] [--room] [--capacity] [--start YYYY-MM-DD] [--end YYYY-MM-DD] [--weekday 0-6] [--start-time HH:MM] [--end-time HH:MM] [--schedule "1 16:00-17:00,3 16:00-17:00"]`；`list`；`show --class <ref>`；`schedule --class <ref> --weekday <day> --start-time HH:MM --end-time HH:MM` | 班別＋時間表 |
| 報讀 | `education enrollment enroll --company <CODE> --student <ref> --course <ref> [--class <ref>] [--guardian <ref>] [--plan] [--fee] [--discount-type] [--discount-value] [--lessons] [--term-name] [--billing-day 1-28] [--start YYYY-MM-DD] [--end YYYY-MM-DD]`；`list [--status] [--student] [--course] [--class]`；`status`；`fee` | 報讀／收費 |
| 學費單 | `education tuition generate --company <CODE> --period YYYY-MM [--enrollment <ref>] [--issue-date] [--due-date] [--pdf]`；`list [--period] [--status] [--student] [--enrollment]`；`show <ref>` | 學費單自動化（quote → invoice → PDF） |
| 收據核對 | `education receipt ingest --company <CODE> [--file <圖/PDF>] [--ocr-json] [--amount] [--payer] [--date] [--reference] [--student] [--invoice]`；`cloud-ingest`（OCR → 寫 cloud PostgreSQL）；`list [--status]`；`attach --id <id> --invoice <no>`；`confirm --id <id> [--pdf] [--notify]`；`reject --id <id> [--reason]` | 收據 OCR／配對／確認入帳（Dr Bank／Cr AR）／拒絕 |
| 催繳＋通知 | `education reminder due`、`queue`、`message`、`invoice --id <ref>`、`notification list [--status] [--kind]`、`sent --id <id>` | 催繳清單／排隊 WhatsApp 通知／通知 outbox |
| 對帳單 | `education statement parent --company <CODE> --party <學生/家長/Party ref> --month YYYY-MM [--out <file>]` | 家長月結對帳單 PDF |
| 時間表 | `education timetable pdf --company <CODE> [--class <ref>] [--student <ref>] [--out <file>]` | 班別時間表 PDF |
| 點名 | `education attendance mark --enrollment <ref> --date YYYY-MM-DD --status present｜absent｜late｜leave｜makeup [--remark]`；`roll --class <ref> --date YYYY-MM-DD [--entry "S001:present"]...`；`list`；`summary --student <ref>` | 點名／出席統計 |
| 請假 | `education leave record --company <CODE> --enrollment <ref> --date YYYY-MM-DD [--reason]` | 請假（配額） |
| 補堂 | `education makeup schedule --enrollment <ref> --original YYYY-MM-DD --makeup YYYY-MM-DD [--class <ref>] [--remark]`；`complete --id <id>`；`cancel --id <id>`；`list [--enrollment] [--student] [--status]`；`remind-class --class <ref> --date YYYY-MM-DD [--queue]` | 補堂安排／完成／取消／上堂提醒 |

中文 alias 一樣得：`./bin/acc 學生 新增 …`、`課程 新增 …`、`班別 新增 …`、`報讀 …`、`學費單 出單 --period …`、`收據核對 確認 …`、`催繳 排隊 …`、`家長對帳單 …`、`時間表 PDF …`、`點名 …`、`請假 記錄 …`、`補堂 安排 …`。

#### 其他 CLI groups（本地 SQLite）

| Group | 用途（subcommands 見下面完整清單） | 常用例子 |
|---|---|---|
| `doctor`／`init`／`migrate`／`commands` | 環境檢查、初始化 platform DB＋預設公司、migrate、列出全部指令 | `./bin/acc doctor`；`./bin/acc init` |
| `company`（公司） | 公司 create／list／show／ensure／use／current／rename／number／bank／channel | `./bin/acc 公司 新增 --code SCH --name "ABC 教育中心" --fiscal-year-start 2027-01-01` |
| `account`（會計科目） | 科目表 | `./bin/acc 會計科目 清單 --company SCH` |
| `party`（客戶供應商） | 客戶／供應商 | `./bin/acc 客戶供應商 清單 --company SCH` |
| `quote`（報價） | new／revise／send／accept／renumber／show／list | `./bin/acc 報價 新增 --company SCH --customer "陳記" --date 2026-12-29 --item "急凍牛腱|8|118|4100"` |
| `invoice`（發票） | issue／plan／issue-version／list／show／void | `./bin/acc 發票 開立 --company SCH --quote <Q號> --date 2026-12-29 --pdf` |
| `bill`（供應商單） | create／list／show／void | `./bin/acc 供應商單 新增 ...` |
| `payment`（收支） | record／confirm／show／list | `./bin/acc 收支 新增 --company SCH --direction in --party "陳記" --date 2026-12-30 --amount 944 --invoice "INV-…:944" --receipt-pdf` |
| `journal`（分錄） | post／list／show／reverse | `./bin/acc 分錄 新增 ...` |
| `opening`（期初） | set／show／confirm／import／template | `./bin/acc 期初 匯入 --company SCH --file opening.csv` |
| `credit-note`（退款單） | issue／list／show／void／apply／unapply | `./bin/acc 退款單 開立 ...` |
| `month-end`（月結） | close／check／list | `./bin/acc 月結 結帳 --company SCH --month 2026-12` |
| `year-end`（年結） | close／list／show | `./bin/acc 年結 結帳 --company SCH --year 2026` |
| `bank`（對數） | import／formats／list／auto-match／manual-match／export／reconcile | `./bin/acc 對數 匯入 --company SCH --file bank.csv`；`對數 對數 --month 2026-12` |
| `report`（報表） | trial-balance／cashbook／journal／ar-aging／ap-aging／pnl／balance-sheet；`report pdf`（7 種 T0 報告 PDF） | `./bin/acc 報表 損益表 --company SCH --from 2026-12-01 --to 2026-12-31`；`./bin/acc 營商智庫 pdf --company SCH --type ad-spend --period 2026-12` |
| `pdf`（列印） | quote／invoice／bill／goods-receipt／credit-note／receipt／standalone-receipt | `./bin/acc 列印 報價 --company SCH --number Q-…` |
| `statement`（對帳單） | pdf（客戶月結對帳單） | `./bin/acc 對帳單 PDF --company SCH --party 001 --month 2026-12` |
| `installment`（分期付款） | set／show | `./bin/acc 分期付款 設定 --company SCH --quote Q-… --count 3 --first-date 2027-01-15` |
| `inventory`（產品／庫存） | product（清單／新增／睇／修改／換算／別名）、stock（清單／睇／紀錄／調整） | `./bin/acc 產品 新增 --company SCH --name "急凍牛腱" --unit 盒 --cost 60 --sell 88` |
| `goods-receipt`（進貨單／入貨） | scan／list／show／header／add-line／edit-line／delete／correct／confirm／print；`存貨後台` web UI | `./bin/acc 入貨 掃描 --company SCH --file 進貨單.jpg` |
| `upload`（上載歸檔） | intake／batch／list／history／file／post／edit／match／skip | `./bin/acc 上載 接收 --company SCH ...` |
| `receipt`（會計收據 OCR） | scan／post／attach／show／list | `./bin/acc 收據 掃描 --company SCH --file 收據.jpg` |
| `ocr`（掃描） | 準確度測試 | `./bin/acc 掃描 準確度測試 ...` |
| `dropbox`（雲端） | connect／upload-service／status／test／tree／find／download／upload／list／move／sync／backup／backups／restore／platform-backup／platform-backups／restore-platform／disconnect | `./bin/acc 雲端 狀態 --company SCH` |
| `user`（用戶）／`group`（群組）／`tenant`（會計公司） | 用戶角色邀請、群組綁定、多租戶檢查 | `./bin/acc 用戶 清單 --company SCH` |
| `audit`（紀錄） | 清單／匯出 CSV | `./bin/acc 紀錄 清單 --company SCH` |
| `monitor`（監察） | 狀態／檢查 | `./bin/acc 監察 狀態` |
| `renewal`（續期） | 清單／新增／完成／取消／到期／標記 | `./bin/acc 續期 清單 --company SCH` |
| `flowauto`（同步） | 設定／對應／狀態／執行／對帳／文件／網頁鉤／回填／用戶／批核／訂閱／開戶 | `./bin/acc 同步 狀態 --company SCH` |

<details>
<summary>完整 CLI 指令清單（<code>./bin/acc commands</code> 原始輸出，278 行）</summary>

```
檢查	Check Node, SQLite, paths, and project state
初始化	Initialise platform DB and default company with default chart
更新資料庫	Apply pending migrations
公司	Company management
公司 新增	Create a company workspace and seed its chart of accounts
公司 清單	List companies
公司 睇	Show one company
公司 確保	Create a company workspace if missing
公司 切換	Set the active company
公司 目前	Show the active company
公司 改名	Rename a company (display and legal name)
公司 編號	3-digit company number used in document numbers
公司 編號 設定	Set the 3-digit company number
公司 銀行	Bank details printed on invoices and receipts
公司 銀行 設定	Set bank details for a company
公司 銀行 睇	Show bank details for a company
公司 通道	Channel account mapping (WhatsApp bridge)
公司 通道 設定	Map a company to a channel account
公司 通道 清單	List channel account mappings for a company
會計科目	Chart of accounts
會計科目 清單	List a company chart of accounts
指令清單	List every CLI command and what it does
客戶供應商	Customers and suppliers
客戶供應商 新增	Create a customer or supplier
客戶供應商 清單	List customers and suppliers
報價	Quotations
報價 新增	Create a new quotation case and version 01
報價 改版	Create a new version of an open quotation case
報價 發出	Mark a quotation as sent
報價 接受	Accept a quotation, lock the case, and store its number
報價 重編號	Convert legacy 12-digit quote numbers to 15-digit company-scoped numbers
報價 睇	Show a quotation with its line items
報價 清單	List all quotation cases and versions
發票	Sales invoices
發票 開立	Issue a sales invoice from an accepted quotation
發票 預覽	Preview invoicing a specific quote version, including replacement actions
發票 按版本開立	Issue an invoice from a specific quote version, replacing the existing case invoice
發票 清單	List sales invoices with balances
發票 睇	Show an invoice with line items and journal
發票 作廢	Void an unpaid invoice and reverse its journal
供應商單	Supplier bills (AP)
供應商單 新增	Record a supplier bill (accounts payable)
供應商單 清單	List supplier bills with balances
供應商單 睇	Show a supplier bill with line items and journal
供應商單 作廢	Void an unpaid supplier bill and reverse its journal
收支	Receipts and payments
收支 新增	Record a receipt or payment and allocate it to invoices/bills
收支 確認	Confirm a pending payment and post its journal
收支 睇	Show a receipt/payment with allocations and journal
收支 清單	List receipts and payments
分錄	General journal
分錄 新增	Post a balanced manual journal entry
分錄 清單	List journal entries for a month
分錄 睇	Show a journal entry with its lines
分錄 沖銷	Reverse a posted journal entry with an opposite entry
期初	Opening balances
期初 設定	Set opening balances and opening AR/AP items
期初 睇	Show opening balances and opening AR/AP items
期初 確認	Post opening balances and lock them
期初 匯入	Import opening balances and AR/AP items from CSV
期初 範本	Print or write an opening CSV template
報表	Reports
報表 試算表	Trial balance as of a date
報表 現金簿	Cash book for a bank account and month
報表 日記帳	General journal for a month
報表 應收帳齡	AR aging as of a date
報表 應付帳齡	AP aging as of a date
報表 損益表	Profit and loss for a date range (with optional comparison)
報表 資產負債表	Balance sheet as of a date (with optional comparison)
營商智庫 pdf	Generate a T0 business-insight report PDF (journal-logic | asset-classification | ad-spend | cost-reduction | profitability | automation-efficiency | company-workflow)
列印	Generate A4 PDF documents from HTML
列印 報價	Generate a quotation PDF
列印 發票	Generate an invoice PDF
列印 供應商單	Generate a supplier bill PDF
列印 進貨單	Generate a goods receipt (進貨單) PDF
列印 退款單	Generate a credit note PDF
列印 收據	Generate a receipt PDF for an incoming payment, or a standalone receipt from an invoice
列印 單張收據	Generate a standalone receipt PDF without posting a payment
雲端	Dropbox connection and document sync
雲端 連接	Connect a company or the shared service Dropbox via OAuth
雲端 上載服務	Upload a generated document to the shared 政行助手/BOT Dropbox
雲端 狀態	Show Dropbox connection status
雲端 測試	Upload and delete a small test file in Dropbox
雲端 目錄	Write a Markdown tree of the company Dropbox folder
雲端 搵	Find a Dropbox file by name (extension optional)
雲端 下載	Download a file from the company Dropbox root
雲端 上載	Upload a local file under the company Dropbox root
雲端 清單	List a Dropbox folder under the company root
雲端 移動	Move a file/folder inside the company Dropbox root
雲端 同步	Upload generated PDF documents to Dropbox
雲端 備份	Upload an encrypted SQLite backup to Dropbox
雲端 備份清單	List encrypted backups stored in Dropbox
雲端 還原	Download, decrypt, and verify an encrypted backup
雲端 平台備份	Upload an encrypted platform DB backup to service Dropbox
雲端 平台備份清單	List encrypted platform DB backups
雲端 還原平台	Download, decrypt, and verify a platform DB backup
雲端 中斷	Remove the stored Dropbox connection
收據	Receipt OCR / ingest / confirmation
收據 掃描	OCR a receipt image, match it, and stage a pending payment
收據 入數	Post a staged receipt payment, rename in Dropbox, and generate receipt PDF
收據 附加	Attach a quote/invoice reference to a needs-review OCR ingest
收據 睇	Show a receipt ingest record
收據 清單	List recent receipt ingest records
退款單	Credit notes (sales returns / AR reductions)
退款單 開立	Issue a credit note against an invoice
退款單 清單	List credit notes
退款單 睇	Show a credit note
退款單 作廢	Void an unapplied credit note and reverse its journal
退款單 核銷	Apply an unapplied credit note to an invoice
退款單 取消核銷	Reverse a credit note application
月結	Month-end closing
月結 結帳	Close a month and lock its journal entries
月結 檢查	Check whether a month is ready to close
月結 清單	List month-end closings
年結	Fiscal year closing
年結 結帳	Close a fiscal year and roll P&L into retained earnings
年結 清單	List fiscal year closings
年結 睇	Show a fiscal year closing
紀錄	Audit log
紀錄 清單	List audit log entries
紀錄 匯出	Export audit log to CSV
對數	Bank statement import
對數 匯入	Import a bank statement CSV
對數 格式	List built-in bank CSV adapters
對數 清單	List imported bank transactions
對數 自動配對	Auto-match bank transactions to journal entries
對數 人手配對	Manually match a bank transaction to a journal entry
對數 匯出	Export bank transactions to CSV for reconciliation
對數 對數	Bank reconciliation for a month
群組	WhatsApp group to company binding
群組 綁定	Bind a WhatsApp group to a company
群組 解析	Resolve a WhatsApp group to its company
群組 搵	List active groups bound to a company
群組 邀請	Set the WhatsApp group invite URL used by tenant invites
群組 完成	Mark group onboarding as completed
群組 職級	Group-scoped roles
群組 職級 清單	List group-scoped roles
群組 職級 設定	Set a group/global role for an external WhatsApp id
上載	Client upload intake and filing
上載 接收	Record a group upload, OCR it, and deduplicate
上載 批次	Show a batch and its upload items
上載 清單	List the latest upload batch for a group
上載 紀錄	List filed upload batches for a group
上載 文件	Prepare selected uploads without posting or Dropbox
上載 入數	Post receipt accounting and archive to Dropbox
上載 改	Manually correct OCR data for an upload item
上載 配單	Attach an invoice or quote to an upload item
上載 略過	Skip selected uploads
會計公司	Multi-tenant onboarding and readiness
會計公司 清單	List tenants and readiness
會計公司 檢查	Show tenant onboarding readiness
掃描	OCR utilities
掃描 準確度測試	Run OCR over a folder of images/PDFs sequentially
用戶	Company users, roles, and invites
用戶 清單	List users and roles for a company
用戶 設職級	Create/update a user and company role
用戶 停用	Disable a user for a company
用戶 啟用	Enable a user for a company
用戶 邀請	Create a user invite token
用戶 邀請清單	List invites for a company
用戶 撤銷	Revoke a pending invite
用戶 接受	Accept an invite with the sender phone
用戶 建立負責人	Create/refresh the legacy owner as platform_admin for every company
用戶 接受待處理	Auto-accept the latest pending invite for a phone
用戶 解析	Resolve an effective company role for a phone
用戶 檢查	Check an authorization action for a phone
監察	Lightweight system and backup monitoring
監察 狀態	Show backup, restore, Dropbox, disk, and alert status
監察 檢查	Exit 1 when daily, restore, backup, Dropbox, or disk is unhealthy
續期	Document renewal dates (BR, NAR1, etc.)
續期 清單	List renewal records for a company
續期 新增	Add a renewal date manually
續期 完成	Mark a renewal as renewed/done
續期 取消	Cancel a renewal and its reminders
續期 到期	List renewals with a reached reminder checkpoint
續期 標記	Mark reminder checkpoints as sent
同步	同步至 flowauto.fit（TAccounts）整合 API
同步 設定	設定／更新公司 flowauto 整合憑證
同步 對應	設定或查看科目代碼對應（claudecode code -> flowauto code）
同步 狀態	查看同步設定、outbox 統計與最近事件
同步 執行	推送 pending outbox 事件到 flowauto
同步 對帳	比對 claudecode 本地分錄與 flowauto 總帳
同步 文件	排隊上傳文件／PDF 到 flowauto 單據庫
同步 網頁鉤	啟動 flowauto webhook 接收器（HMAC 驗簽 + WhatsApp 通知）
同步 回填	將未入 outbox 的已過帳分錄補回同步隊列
同步 用戶	以電話號碼查詢 flowauto 用戶對應（角色／凍結狀態）
同步 批核	同步 flowauto 待批核分錄狀態到本地 outbox
同步 訂閱	查詢 flowauto 公司訂閱狀態
同步 開戶	建立本地公司 workspace 並綁定現有 flowauto 公司
產品	Product master (產品): SKU, aliases, unit conversions, latest cost
產品 清單	List products and current stock
產品 新增	Add a product to the product master
產品 睇	Show one product with aliases, conversions and stock
產品 修改	Update a product (name, cost, aliases, conversions, active)
產品 換算	Set a custom unit conversion to base unit, e.g. 1 箱 = 12 盒
產品 別名	Add aliases used by AI product matching
庫存	Stock on hand (庫存) and stock movements
庫存 清單	List stock on hand per product
庫存 睇	Show stock for one product
庫存 紀錄	List stock movements (in / out / adjustment)
庫存 調整	Adjust stock in base units (signed delta, e.g. opening stock)
進貨單	Goods receipts (入貨單 / 進貨單): AI intake, edit, confirm, PDF
入貨 掃描	AI-read a delivery note photo (入貨) into a draft goods receipt
入貨 清單	List goods receipts
入貨 睇	Show a goods receipt (by id or number)
入貨 標題	Update draft header fields (supplier, dates, handler, remark)
入貨 新增	Add a line to a draft goods receipt
入貨 改	Edit a line: map product, qty, unit, cost or discount
入貨 刪除	Remove a line from a draft goods receipt
入貨 更正	Apply a WhatsApp correction template, e.g. "修改 / 牛腱肉 8盒 / 美國肥牛片 4盒 / 日期 2026-10-31"
入貨 確認	Confirm + post: stock in, HKCN number, supplier bill & Dr 1300 / Cr 2000
入貨 列印	Generate the 進貨單 PDF for a confirmed goods receipt
存貨後台	Start the inventory admin web page (入庫單 / 產品 / 庫存)
分期付款	Quote installment plans (分期付款設定)
分期付款 設定	Set an installment plan on a quotation
分期 睇	Show the installment plan of a quotation
對帳單	Customer month-end statements (月結對帳單)
對帳單 PDF	Generate a month-end customer statement PDF
教育	教育／課程管理：學生、家長、課程、班別、報讀、學費單、收據核對、點名
學生	學生主檔
學生 新增	新增學生（可同時新增主要家長及 Connection Party）
學生 清單	學生清單
學生 睇	學生資料
學生 狀態	更新學生狀態
education guardian	家長／監護人
家長 連結	連結家長與學生（建立／重用 Customer Party）
導師	導師
導師 新增	新增導師
導師 清單	導師清單
課程	課程
課程 新增	新增課程（收費計劃：每堂／每月／每期）
課程 清單	課程清單
班別	班別及時間表
班別 新增	新增班別（可同時設定時間表）
班別 清單	班別清單
班別 睇	班別詳情
班別 時間表	加班別時間表
education enrollment	報讀及收費計劃
報讀 清單	報讀清單
報讀 狀態	更新報讀狀態
報讀 收費	更新收費計劃（費用／折扣）
報讀	學生報讀課程／班別（設定收費計劃及折扣）
學費單	學費單自動化
學費單 產生	產生學費單（指定報讀或按月／按期自動出單）
學費單 清單	學費單清單
學費單 睇	學費單詳情
收據核對	學費收據核對
收據核對 掃描	OCR 入數紙／收據並配對學生／學費單（待確認）
education receipt cloud-ingest	OCR 收據並寫入 cloud Postgres（自動對單／入帳）
收據核對 清單	收據核對清單
收據核對 配單	人手配對收據至學費單
收據核對 確認	確認收據：入帳（Dr Bank / Cr AR）＋收據 PDF
收據核對 拒絕	拒絕收據（不入帳）
催繳	催繳及家長通知
催繳 清單	未交學費清單
催繳 排隊	排隊未交學費 WhatsApp 提醒（重複不會再發）
催繳 訊息	未交學費提醒文字
education reminder invoice	排隊學費單 WhatsApp 通知
家長通知	家長通知 outbox
家長通知 清單	通知清單
家長通知 已發	標記通知已發送
education statement	家長月結對帳單 PDF
家長對帳單	家長月結對帳單 PDF（學生／家長／Party）
時間表	班別時間表 PDF
時間表 pdf	時間表 PDF（全部／班別／學生）
點名	點名／出席
點名 記錄	記錄學生出席
點名 班	班別點名（--entry "學生:狀態" 可重複）
點名 清單	出席紀錄
點名 統計	出席統計
請假	請假
請假 記錄	記錄請假
補堂	補堂
補堂 安排	安排補堂
補堂 完成	完成補堂（更新出席）
補堂 取消	取消補堂
補堂 清單	補堂清單
education remind-class	排隊班別上堂 WhatsApp 提醒（--queue 寫入 outbox；否則只顯示文字）
```

</details>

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
- 家長網站同導師手機 App 已做：tokenised `/parent/<token>`、`/tutor/<token>`（見上）。
- Cloud `.env` 未有 Dropbox token，收據圖暫時留 Postgres `sourceContent`。有 token 就會改存 `/companies/<code>/education/receipts/<sha>.jpg`，DB 只留 path。
- CLI `./bin/acc education …` 仍然寫 bot SQLite。WhatsApp 教育指令已行 cloud；舊會計 WhatsApp 指令已停用。
- `education-cloud` 冇 DB-backed 自動測試（只有 tsc／lint／build／PDF smoke）；核心邏輯測試喺 `education-bot`。
- 生產環境 OCR 依賴現有 Ollama 模型；WhatsApp 通知 outbox 排程每 5 分鐘 poll active company。

## 驗證
- `education-bot/`：`npm test`（243 pass = 232 Core + 11 Pack C）、`npm run typecheck`
- `education-cloud/`：`npx tsc --noEmit`、`npm run lint`、`npm run build`、`npm run test:pdf`（16 模板）
