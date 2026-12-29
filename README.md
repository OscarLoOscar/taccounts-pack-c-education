# Pack C — 教育／課程管理（TAccounts 產品線 C）

Base：Core T1（commit `d600230`，同 `core/` 相同）＋ 教育行業模組。核心系統包括 `education-bot/`（WhatsApp bot / CLI / SQLite / OCR / PDF）同 `education-cloud/`（Next.js 16 雲端會計 / Prisma / hash 鏈 / 整合 API）。

## 目標客戶
補習社、琴行、興趣班、教育中心、幼稚園／學前機構。

## ECST Instagram 對應 Reels（https://www.instagram.com/ecst.erp/）
- T2：#56 AI 課程管理：學費單及收據核對、#87 AI 課程管理：學費及發票自動化
- T5：#100 課堂管理：學生家長網站及導師 App

## Pack C 要加嘅模組（基於 Core T1）
1. 主檔：學生、家長／監護人、聯絡電話（WhatsApp）、課程、班別、導師、上課時間表。
2. 報讀／收費：學生報讀課程、學費計劃（每堂／每月／每期）、折扣、優惠。
3. 學費單及發票自動化：按月／按期自動產生學費單（recurring invoice，重用 Core 的 recurring 概念）、PDF 學費單／發票（Core PDF 模板）。
4. 收據核對：家長 WhatsApp 上傳入數紙／收據相片 → OCR → 配對學生／學費單 → 待確認 → 確認後出收據 PDF＋入帳（分錄經 core accounting service）。
5. 催繳／提醒：未交學費提醒（WhatsApp），月結家長對帳單（Core statement PDF 可重用）。
6. 課堂管理（基本）：點名／出席、請假、補堂紀錄；家長 WhatsApp 通知（收據、學費單、上堂提醒）。
7. Stretch（如時間許可）：家長網站（Next.js 頁面）／導師手機 PWA 查看時間表。
8. 兩個系統都要改：`education-bot`（SQLite migration、service、CLI＋中文 alias、WhatsApp router、PDF、tests）；`education-cloud`（Prisma 學生/課程 models、integration/tRPC API、PDF 模板，沿用 Core 鐵律：`postEntry()`、`companyId`、audit log）。

## 鐵律
- Σ Debit = Σ Credit；所有正式分錄經 `education-cloud/src/server/services/posting.ts` 的 `postEntry()`。
- 報表用快照增量，禁止全表 SUM；新表必有 `companyId`；關鍵操作寫 audit log；唔好 commit `.env`、本地 DB、node_modules。

## 已實作（Pack C on Core T1）
### education-bot（SQLite / CLI / WhatsApp / PDF）
- Migration `020_education.sql`：students、guardians、student_guardians、tutors、courses、classes、class_schedules、enrollments、tuition_invoices、tuition_receipts、attendance_records、makeup_lessons、notifications。
- Services：`education.ts`（主檔＋報讀＋收費計劃／折扣）、`tuition.ts`（quote → invoice 學費單自動化）、`education-receipts.ts`（OCR 收據配對＋確認入帳）、`education-reminders.ts`（催繳、notification outbox、家長對帳單）、`education-classroom.ts`（點名／請假／補堂／通知）。
- PDF：`pdf/education.ts`（學費單、家長對帳單、時間表）；收據 PDF 重用 Core `renderReceiptPdf`。
- CLI：`education ...`（中文 alias：`學生`、`課程`、`班別`、`報讀`、`學費單`、`收據核對`、`催繳`、`家長對帳單`、`時間表`、`點名`、`請假`、`補堂`、`家長通知`、`導師`）。
- WhatsApp：`bridge/router/lib/education-commands.mjs`（`/學費`、`/收據核對`、`/點名` 等）；caption「學費收據」相片自動入收據核對；notification outbox 定時發送（`startEducationScheduler`）。

### education-cloud（Next.js / Prisma / tRPC / 整合 API）
- Prisma models：Student、Guardian、StudentGuardian、Tutor、Course、CourseClass、ClassSchedule、Enrollment、TuitionInvoice、TuitionReceipt、AttendanceRecord、MakeupLesson（全部含 `companyId`）。
- Service `src/server/services/education.ts`：學費單重用 `createTradeDocument` + `issueTradeDocument`（經 `postEntry()`，Dr 1120 / Cr 收入；收據 Dr 1102 / Cr 1120）。
- tRPC `education.*`；整合 API：`POST/GET education/students`、`POST education/enrollments`、`POST/GET education/tuition-invoices`、`POST education/receipts`、`POST education/receipts/:id/confirm`。
- PDF 模板 `src/server/pdf/education.ts`（tuition invoice / parent statement / timetable）＋ `scripts/smoke-pdf.ts` 案例。
