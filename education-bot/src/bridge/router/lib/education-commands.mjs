// Pack C — 教育／課程管理 WhatsApp commands.
// Canonical form after normalisation:
//   /education <action> [args...]
// Chinese aliases (/學費, /學費單, /收據核對, /催繳, /點名, /請假, /補堂,
// /家長對帳單, /時間表, /學生, /課程, /班別, /報讀) are rewritten by
// command-names.mjs before this handler sees them.

function usage() {
  return [
    '🎓 教育／課程管理',
    '',
    '📄 學費單',
    '/學費 清單 [YYYY-MM] — 學費單清單',
    '/學費 出單 YYYY-MM — 自動產生學費單（quote → invoice → PDF）',
    '/學費 睇 <發票號> — 學費單詳情 + PDF',
    '/學費 催繳 — 未交學費及提醒文字',
    '/學費 提醒 — 排隊 WhatsApp 催繳通知（重複不會再發）',
    '',
    '🧾 收據核對',
    '/收據核對 清單 [狀態] — 待確認／已確認收據',
    '/收據核對 確認 <編號> — 確認入帳（Dr Bank / Cr AR）',
    '/收據核對 配單 <編號> <發票號> — 人手配對學費單',
    '/收據核對 拒絕 <編號> — 拒絕收據（不入帳）',
    '',
    '👩‍🏫 課堂',
    '/點名 <班別> <日期> <學生:present|absent|late|leave> ...',
    '/點名 統計 <學生> — 出席統計',
    '/請假 <報讀編號或日期> <日期> [原因]',
    '/轉堂 <日期> [報讀編號] — 請假並按原 teacher → 另一班 → 操卷班自動補堂',
    '/補堂 安排 <報讀編號> <原堂日期> <補堂日期>',
    '/補堂 清單｜/補堂 完成 <編號>｜/補堂 取消 <編號>',
    '/教育 上堂提醒 <班別> <日期> — 排隊家長上堂提醒',
    '',
    '👨‍👩‍👧 家長 / 學生',
    '/學生 清單｜/學生 新增 <名稱> [家長名] [電話]',
    '/報讀 <學生> <課程> [班別]',
    '/家長對帳單 <學生> <YYYY-MM> — 月結家長對帳單 PDF',
    '/時間表 [班別] — 班別時間表 PDF',
    '',
    '📣 通知',
    '/家長通知 清單 [狀態]｜/家長通知 已發 <編號>',
  ].join('\n');
}

export function isEducationReceiptCaption(body) {
  return /(?:學費收據|收據核對|學費入數|交學費|過數紙|過數|付款截圖|轉帳|cap\s*screen|tuition\s*receipt)/i.test(
    String(body ?? ''),
  );
}

export function createEducationCommands(deps) {
  const {
    runAcc,
    sendWhatsAppMedia,
    sendWhatsAppText,
    chatTarget,
    currentCompanyCode,
    log,
    errorMessage,
    DEFAULT_ACCOUNT_ID,
  } = deps;

  async function sendPdf(target, pdfPath, caption, accountId) {
    if (!target || !pdfPath) return false;
    try {
      await sendWhatsAppMedia({
        target,
        mediaPath: pdfPath,
        caption,
        accountId: accountId ?? DEFAULT_ACCOUNT_ID,
      });
      return true;
    } catch (error) {
      log(`education pdf send failed path=${pdfPath}: ${error?.message ?? error}`);
      return false;
    }
  }

  async function resolveCompany(options) {
    if (options.company) return options.company;
    if (options.isGroup) return null;
    return (await currentCompanyCode()) || null;
  }

  async function handleEducationCommand(body, ctx, event, options = {}) {
    const text = String(body ?? '')
      .replace(/^\s*\/?(?:education|教育)\s*/i, '')
      .trim();
    const tokens = text.split(/\s+/).filter(Boolean);
    let action = (tokens.shift() ?? 'list').toLowerCase();

    if (action === 'help' || action === '說明') {
      return { text: usage() };
    }

    const readActions = new Set([
      'list',
      'show',
      'overdue',
      'receipt-list',
      'student-list',
      'student-show',
      'course-list',
      'class-list',
      'notification-list',
      'timetable',
      'statement',
      'attendance-list',
      'attendance-summary',
      'makeup-list',
      'tutor-list',
    ]);
    const parentActions = action === 'leave' || action === 'transfer';
    const allowed = parentActions
      ? true
      : readActions.has(action)
        ? options.reportReader || options.companyAdmin || options.accountingAdmin
        : options.accountingAdmin || options.companyAdmin;
    if (!allowed) {
      return {
        text: '⛔ 你嘅 role 唔可以做教育管理操作（需要 會計 / 管理員）。',
      };
    }

    if (action === 'attendance-summary') {
      tokens.unshift('統計');
      action = 'attendance';
    } else if (action === 'attendance-list') {
      tokens.unshift('清單');
      action = 'attendance';
    }

    const cloud = await import('./cloud-education.ts');
    const company = await resolveCompany(options);
    if (!company && !cloud.cloudEducationConfigured()) {
      return { text: '此群組未綁定公司，請先由 會計 / ITE 用 /群組 綁定。' };
    }
    const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;
    const target = chatTarget(ctx, event);

    const acc = (args) => runAcc(['education', ...args, '--company', company, '--json']);

    try {
      if (!cloud.cloudEducationConfigured()) {
        return { text: '教育指令要設定 EDUCATION_CLOUD_URL / KEY_ID / SECRET，資料以 cloud Postgres 為準。' };
      }

      if (action === 'list') {
        const period = tokens[0];
        const result = await cloud.cloudListTuition(period);
        const rows = Array.isArray(result?.invoices) ? result.invoices : [];
        if (!rows.length) return { text: '📄 暫無學費單。' };
        const lines = [`📄 學費單${period ? ` · ${period}` : ''}`];
        for (const row of rows.slice(0, 20)) {
          lines.push(
            `- ${row.docNo ?? '(pending)'}｜${row.studentName}｜${row.courseName}｜${row.period}｜${row.status}｜HK$${row.total}（欠 HK$${row.remainingAmount}）`,
          );
        }
        return { text: lines.join('\n') };
      }

      if (action === 'generate') {
        const period = tokens[0];
        if (!period) {
          return { text: '用法：/學費 出單 YYYY-MM（或學期名稱）' };
        }
        const result = await cloud.cloudGenerateTuition(period);
        const created = Array.isArray(result?.created) ? result.created : [];
        const existing = Array.isArray(result?.existing) ? result.existing : [];
        const errors = Array.isArray(result?.errors) ? result.errors : [];
        const lines = [
          `✅ 學費出單 ${period}`,
          `- 新出：${created.length}`,
          `- 已存在：${existing.length}`,
          `- 錯誤：${errors.length}`,
        ];
        for (const row of created.slice(0, 10)) {
          lines.push(`  ${row.docNo} ${row.studentName} HK$${row.total}`);
        }
        for (const err of errors.slice(0, 5)) {
          lines.push(`  ⚠️ ${err.studentName}: ${err.error}`);
        }
        return { text: lines.join('\n') };
      }

      if (action === 'show') {
        const ref = tokens[0];
        if (!ref) return { text: '用法：/學費 睇 <發票號>' };
        const result = await cloud.cloudListTuition();
        const row = (result?.invoices ?? []).find((item) => item.docNo === ref || item.id === ref);
        if (!row) return { text: `搵唔到學費單 ${ref}` };
        return {
          text: [
            `📄 ${row.docNo ?? ref}`,
            `學生：${row.studentName ?? '-'}`,
            `課程：${row.courseName ?? '-'}${row.className ? `（${row.className}）` : ''}`,
            `期別：${row.period ?? '-'}`,
            `狀態：${row.status ?? '-'}`,
            `金額：HK$${row.total ?? '-'}（尚欠 HK$${row.remainingAmount ?? '-'}）`,
          ].join('\n'),
        };
      }

      if (action === 'overdue') {
        const result = await cloud.cloudListTuition();
        const rows = (result?.invoices ?? []).filter((row) => Number(row.remainingAmount) > 0 && row.status !== 'VOID');
        if (!rows.length) return { text: '✅ 暫無未交學費。' };
        return {
          text: rows
            .slice(0, 10)
            .map((row) => `${row.docNo}｜${row.studentName}｜欠 HK$${row.remainingAmount}`)
            .join('\n'),
        };
      }

      if (action === 'remind') {
        const result = await cloud.cloudListTuition();
        const rows = (result?.invoices ?? []).filter((row) => Number(row.remainingAmount) > 0 && row.status !== 'VOID');
        return { text: `🔔 未交學費 ${rows.length} 張。催繳通知以 cloud 通知為準。` };
      }

      if (action === 'receipt') {
        const file = tokens[0];
        if (!file) return { text: '用法：影相 caption 打「學費收據」，或 /收據核對 掃描 <檔案路徑>' };
        const result = await runAcc(['education', 'receipt', 'cloud-ingest', '--file', file, '--json']);
        const row = result?.receipt ?? {};
        return {
          text: [
            `🧾 學費收據 ${row.id ?? ''}`,
            `狀態：${row.status ?? '-'}`,
            `金額：HK$${row.amount ?? '-'}｜日期：${row.paymentDate ?? '-'}`,
            `配對：${row.invoiceDocNo ?? '未配對'}`,
          ].join('\n'),
        };
      }

      if (action === 'receipt-list') {
        if (cloud.cloudEducationConfigured()) {
          const statusMap = {
            pending: 'PENDING',
            needs_review: 'NEEDS_REVIEW',
            confirmed: 'CONFIRMED',
            rejected: 'REJECTED',
          };
          const raw = tokens[0]?.toLowerCase();
          const result = await cloud.cloudListReceipts(raw ? (statusMap[raw] ?? raw.toUpperCase()) : undefined);
          const rows = Array.isArray(result?.receipts) ? result.receipts : [];
          if (!rows.length) return { text: '🧾 暫無收據核對記錄。' };
          return {
            text: [
              '🧾 收據核對',
              ...rows.slice(0, 15).map(
                (row) =>
                  `- ${row.id}｜${row.status}｜HK$${row.amount ?? '-'}｜${row.invoiceDocNo ?? '-'}｜${row.payerName ?? '-'}`,
              ),
            ].join('\n'),
          };
        }
      }

      if (action === 'receipt-confirm') {
        const id = tokens[0];
        if (!id) return { text: '用法：/收據核對 確認 <編號>' };
        const result = await cloud.cloudConfirmReceipt(id);
        const row = result?.receipt ?? {};
        return {
          text: [
            `✅ 已確認收據 ${id}`,
            `- 收據：${row.receiptDocNo ?? '-'}`,
            `- 學費單：${row.invoiceDocNo ?? '-'}`,
            `- 狀態：${row.status ?? '-'}`,
          ].join('\n'),
        };
      }

      if (action === 'receipt-reject') {
        const id = tokens[0];
        if (!id) return { text: '用法：/收據核對 拒絕 <編號>' };
        await cloud.cloudRejectReceipt(id);
        return { text: `🗑️ 已拒絕收據 ${id}（未入帳）` };
      }

      if (action === 'receipt-attach') {
        const [id, invoice] = tokens;
        if (!id || !invoice) return { text: '用法：/收據核對 配單 <編號> <發票號>' };
        const result = await cloud.cloudAttachReceipt(id, invoice);
        return {
          text: `✅ 收據 ${id} 已配對 ${result?.receipt?.invoiceDocNo ?? invoice}，請打 /收據核對 確認 ${id}`,
        };
      }

      if (action === 'attendance') {
        const summaryIndex = tokens.indexOf('統計');
        if (summaryIndex >= 0) {
          const student = tokens[summaryIndex + 1];
          const result = await cloud.cloudAttendanceSummary(student);
          const s = result?.summary ?? {};
          return {
            text: `📊 出席統計：出席 ${s.present ?? 0}、遲到 ${s.late ?? 0}、缺席 ${s.absent ?? 0}、請假 ${s.leave ?? 0}、補堂 ${s.makeup ?? 0}（出席率 ${((s.attendanceRate ?? 0) * 100).toFixed(1)}%）`,
          };
        }
        if (tokens[0] === '清單') {
          const result = await cloud.cloudListAttendance();
          const rows = Array.isArray(result?.attendance) ? result.attendance : [];
          if (!rows.length) return { text: '📋 暫無點名紀錄。' };
          return {
            text: [
              '📋 點名紀錄',
              ...rows.slice(0, 20).map(
                (row) => `- ${row.sessionDate} ${row.studentName} ${row.status}`,
              ),
            ].join('\n'),
          };
        }
        const [classRef, date, ...entries] = tokens;
        if (!classRef || !date || !entries.length) {
          return { text: '用法：/點名 <班別> <YYYY-MM-DD> <學生:present|absent|late|leave> ...' };
        }
        const parsed = entries.map((entry) => {
          const idx = entry.lastIndexOf(':');
          if (idx <= 0) throw new Error(`點名格式錯誤：${entry}`);
          return { studentRef: entry.slice(0, idx), status: entry.slice(idx + 1) };
        });
        const result = await cloud.cloudRollAttendance({
          classRef,
          sessionDate: date,
          entries: parsed,
        });
        return {
          text: `✅ 已點名 ${result?.klass?.code ?? classRef} ${result?.sessionDate ?? date}（${result?.records?.length ?? 0} 人）`,
        };
      }

      if (action === 'leave' || action === 'transfer') {
        const cloud = await import('./cloud-education.ts');
        if (cloud.cloudEducationConfigured()) {
          const date = tokens.find((token) => /^\d{4}-\d{2}-\d{2}$/.test(token));
          const enrollmentNo = tokens.find((token) => /^ENR-/i.test(token)) ?? null;
          if (!date) return { text: '用法：/轉堂 <YYYY-MM-DD> [報讀編號]' };
          const phone = options.senderPhone || '';
          const staff = options.companyAdmin || options.accountingAdmin;
          const result = await cloud.cloudParentLeave({
            phone: staff && enrollmentNo ? '' : phone,
            sessionDate: date,
            enrollmentNo,
            remark: tokens.filter((token) => token !== date && token !== enrollmentNo).join(' ') || null,
          });
          if (result.makeup) {
            return {
              text: `✅ 已請假 ${date}，自動補堂 ${result.makeup.makeupDate}${result.makeup.remark ? `（${result.makeup.remark}）` : ''}`,
            };
          }
          return { text: `✅ 已請假 ${date}。未有合規補堂日子，請職員喺後台人手轉堂。` };
        }
      }

      if (action === 'makeup-schedule') {
        const [enrollment, original, makeup] = tokens;
        if (!enrollment || !original || !makeup) {
          return { text: '用法：/補堂 安排 <報讀編號> <原堂日期> <補堂日期>' };
        }
        const cloud = await import('./cloud-education.ts');
        if (cloud.cloudEducationConfigured()) {
          const result = await cloud.cloudScheduleMakeup({
            enrollmentNo: enrollment,
            originalDate: original,
            makeupDate: makeup,
          });
          return { text: `✅ 已安排補堂 ${result?.makeup?.id ?? ''}：${original} → ${makeup}` };
        }
      }

      if (action === 'makeup-complete') {
        const id = tokens[0];
        if (!id) return { text: '用法：/補堂 完成 <編號>' };
        await cloud.cloudCompleteMakeup(id);
        return { text: `✅ 補堂 ${id} 已完成` };
      }

      if (action === 'makeup-cancel') {
        const id = tokens[0];
        if (!id) return { text: '用法：/補堂 取消 <編號>' };
        await cloud.cloudCancelMakeup(id);
        return { text: `🗑️ 補堂 ${id} 已取消` };
      }

      if (action === 'makeup-list') {
        const result = await cloud.cloudListMakeups();
        const rows = Array.isArray(result?.makeups) ? result.makeups : [];
        if (!rows.length) return { text: '🧩 暫無補堂紀錄。' };
        return {
          text: [
            '🧩 補堂',
            ...rows.slice(0, 15).map((row) => {
              const original = String(row.originalDate ?? '').slice(0, 10);
              const makeup = String(row.makeupDate ?? '').slice(0, 10);
              return `- ${row.id}｜${row.student?.name ?? row.studentName ?? '-'}｜${original || '-'} → ${makeup}｜${row.status}`;
            }),
          ].join('\n'),
        };
      }

      if (action === 'class-remind') {
        const [classRef, date] = tokens;
        if (!classRef || !date) return { text: '用法：/教育 上堂提醒 <班別> <YYYY-MM-DD>' };
        const result = await cloud.cloudClassRemind(classRef, date);
        return {
          text: `📣 上堂提醒已排隊 ${Array.isArray(result?.created) ? result.created.length : 0} 位家長（${classRef} ${date}）`,
        };
      }

      if (action === 'statement') {
        const [party, month] = tokens;
        if (!party || !month) {
          return { text: '用法：/家長對帳單 <學生／家長> <YYYY-MM>' };
        }
        const result = await cloud.cloudStatementPdf(party, month);
        const pdfPath = cloud.writeCloudPdf(result.filename, result.pdfBase64);
        await sendPdf(target, pdfPath, `📄 家長對帳單 ${party} ${month}`, accountId);
        return { text: `✅ 已產生家長對帳單 ${month}，PDF 已發送` };
      }

      if (action === 'timetable') {
        const classRef = tokens[0];
        const result = await cloud.cloudTimetablePdf(classRef);
        const pdfPath = cloud.writeCloudPdf(result.filename, result.pdfBase64);
        await sendPdf(target, pdfPath, `🗓️ 時間表${classRef ? ` ${classRef}` : ''}`, accountId);
        return { text: `✅ 已產生時間表 PDF` };
      }

      if (action === 'student-list') {
        const result = await cloud.cloudListStudents();
        const rows = Array.isArray(result?.students) ? result.students : [];
        if (!rows.length) return { text: '👨‍🎓 暫無學生。' };
        return {
          text: [
            '👨‍🎓 學生',
            ...rows.slice(0, 20).map((row) => {
              const guardian = row.guardians?.[0];
              return `- ${row.studentNo} ${row.name}｜${guardian?.name ?? '-'}｜${guardian?.whatsappPhone ?? '-'}`;
            }),
          ].join('\n'),
        };
      }

      if (action === 'student-show') {
        const ref = tokens[0];
        if (!ref) return { text: '用法：/學生 睇 <學生編號或名>' };
        const result = await cloud.cloudListStudents();
        const row = (result?.students ?? []).find(
          (item) => item.studentNo === ref || item.name === ref || item.id === ref,
        );
        if (!row) return { text: `搵唔到學生 ${ref}` };
        return {
          text: [
            `👨‍🎓 ${row.studentNo ?? ''} ${row.name ?? ref}`,
            `狀態：${row.status ?? '-'}`,
            `家長：${(row.guardians ?? []).map((g) => `${g.name} ${g.whatsappPhone ?? ''}`).join('、') || '-'}`,
          ].join('\n'),
        };
      }

      if (action === 'student-add') {
        const [name, guardianName, guardianPhone] = tokens;
        if (!name) return { text: '用法：/學生 新增 <學生名> [家長名] [電話]' };
        const result = await cloud.cloudCreateStudent({ name, guardianName, guardianPhone });
        return {
          text: `✅ 已新增學生 ${result?.student?.studentNo ?? ''} ${result?.student?.name ?? name}`,
        };
      }

      if (action === 'course-list') {
        if (cloud.cloudEducationConfigured()) {
          const result = await cloud.cloudListCourses();
          const rows = Array.isArray(result?.courses) ? result.courses : [];
          if (!rows.length) return { text: '📚 暫無課程。' };
          return {
            text: [
              '📚 課程',
              ...rows.slice(0, 20).map(
                (row) =>
                  `- ${row.code} ${row.name}｜${row.planType}｜HK$${row.fee}${row.maxLeavePerTerm != null ? `｜請假上限 ${row.maxLeavePerTerm}` : ''}`,
              ),
            ].join('\n'),
          };
        }
      }

      if (action === 'class-list') {
        if (cloud.cloudEducationConfigured()) {
          const result = await cloud.cloudListClasses();
          const rows = Array.isArray(result?.classes) ? result.classes : [];
          if (!rows.length) return { text: '🏫 暫無班別。' };
          return {
            text: [
              '🏫 班別',
              ...rows.slice(0, 20).map(
                (row) =>
                  `- ${row.code} ${row.name}｜${row.courseName}｜${row.tutorName ?? '-'}｜${row.room ?? '-'}｜${row.kind ?? 'regular'}｜${row.schedules?.length ?? 0} 堂`,
              ),
            ].join('\n'),
          };
        }
      }

      if (action === 'enroll') {
        const [student, course, klass] = tokens;
        if (!student || !course) return { text: '用法：/報讀 <學生> <課程> [班別]' };
        const result = await cloud.cloudEnroll({
          studentRef: student,
          courseCode: course,
          classCode: klass,
        });
        const row = result?.enrollment ?? {};
        return {
          text: `✅ 已報讀 ${row.enrollmentNo ?? ''}：${row.studentName ?? student} → ${row.courseCode ?? course}（淨額 HK$${row.netFee ?? '-'}）`,
        };
      }

      if (action === 'notification-list') {
        const result = await cloud.cloudListNotifications(tokens[0]);
        const rows = Array.isArray(result?.notifications) ? result.notifications : [];
        if (!rows.length) return { text: '📣 暫無通知。' };
        return {
          text: [
            '📣 家長通知',
            ...rows.slice(0, 15).map(
              (row) =>
                `- ${row.id}｜${row.kind}｜${row.status}｜${row.recipientPhone ?? '-'}`,
            ),
          ].join('\n'),
        };
      }

      if (action === 'sent') {
        const id = tokens[0];
        if (!id) return { text: '用法：/家長通知 已發 <編號>' };
        await cloud.cloudMarkNotificationSent(id);
        return { text: `✅ 通知 ${id} 已標記發送` };
      }

      if (action === 'tutor-list') {
        const result = await cloud.cloudListTutors();
        const rows = Array.isArray(result?.tutors) ? result.tutors : [];
        if (!rows.length) return { text: '👩‍🏫 暫無導師。' };
        return {
          text: [
            '👩‍🏫 導師',
            ...rows.map((row) => `- ${row.tutorNo} ${row.name}｜${row.phone ?? '-'}`),
          ].join('\n'),
        };
      }

      if (action === 'tutor-add') {
        const name = tokens.join(' ').trim();
        if (!name) return { text: '用法：/導師 新增 <名稱>' };
        const result = await cloud.cloudCreateTutor(name);
        return {
          text: `✅ 已新增導師 ${result?.tutor?.tutorNo ?? ''} ${result?.tutor?.name ?? name}`,
        };
      }

      if (action === 'course-add') {
        const [name, fee] = tokens;
        if (!name || !fee) return { text: '用法：/課程 新增 <名稱> <每月學費>' };
        if (cloud.cloudEducationConfigured()) {
          const result = await cloud.cloudCreateCourse({ name, fee });
          return {
            text: `✅ 已新增課程 ${result?.course?.code ?? ''} ${result?.course?.name ?? name}`,
          };
        }
      }

      if (action === 'class-add') {
        if (cloud.cloudEducationConfigured()) {
          const course = tokens[0];
          let room = null;
          let nameTokens = tokens.slice(1);
          if (/^room$/i.test(tokens[1] ?? '') && /^[123]$/.test(tokens[2] ?? '')) {
            room = `Room ${tokens[2]}`;
            nameTokens = tokens.slice(3);
          } else if (/^room\s*[123]$/i.test(tokens[1] ?? '')) {
            room = tokens[1];
            nameTokens = tokens.slice(2);
          } else if (/^[123]$/.test(tokens[1] ?? '')) {
            room = `Room ${tokens[1]}`;
            nameTokens = tokens.slice(2);
          }
          const name = nameTokens.join(' ').trim();
          if (!course || !room || !name) {
            return { text: '用法：/班別 新增 <課程> <Room 1|Room 2|Room 3> <班名>' };
          }
          const result = await cloud.cloudCreateClass({ courseCode: course, name, room });
          return {
            text: `✅ 已新增班別 ${result?.class?.code ?? ''} ${result?.class?.name ?? name}｜${result?.class?.room ?? room}`,
          };
        }
      }

      return { text: usage() };
    } catch (error) {
      log(`education command failed action=${action}: ${error?.message ?? error}`);
      return { text: `❌ 教育指令失敗：${error?.message ?? error}` };
    }
  }

  async function handleReceiptPhoto({ company, imagePath, target, accountId, actorUserId }) {
    const cloud = await import('./cloud-education.ts');
    if (!company && !cloud.cloudEducationConfigured()) {
      return { text: '此群組未綁定公司，無法核對學費收據。' };
    }
    if (!imagePath) {
      return { text: '⚠️ 搵唔到收據相片，請再上傳一次。' };
    }
    try {
      if (cloud.cloudEducationConfigured()) {
        const result = await runAcc([
          'education',
          'receipt',
          'cloud-ingest',
          '--file',
          imagePath,
          '--json',
        ]);
        const row = result?.receipt ?? {};
        if (result?.duplicate) {
          return { text: `♻️ 呢張收據已入過系統（${row.id ?? '-'}，${row.status ?? '-'}）。` };
        }
        const lines = [
          `🧾 學費收據 ${row.id ?? ''}`,
          `金額：HK$${row.amount ?? '-'}｜日期：${row.paymentDate ?? '-'}`,
          `配對學費單：${row.invoiceDocNo ?? '未配對'}`,
          `狀態：${row.status ?? '-'}`,
        ];
        if (row.status === 'CONFIRMED') lines.push('✅ 已對過學費單並入帳。');
        else lines.push('未全部對上，已交職員喺後台核對。');
        return { text: lines.join('\n') };
      }
      return { text: '教育收據要設定 EDUCATION_CLOUD_URL / KEY_ID / SECRET。' };
    } catch (error) {
      log(`education receipt photo failed: ${errorMessage?.(error) ?? error}`);
      return { text: `❌ 學費收據處理失敗：${error?.message ?? error}` };
    }
  }

  let notificationTickRunning = false;
  async function notificationTick() {
    if (notificationTickRunning) return;
    notificationTickRunning = true;
    try {
      const cloud = await import('./cloud-education.ts');
      if (!cloud.cloudEducationConfigured()) return;
      const pending = await cloud.cloudListNotifications('QUEUED').catch(() => ({ notifications: [] }));
      const rows = Array.isArray(pending?.notifications) ? pending.notifications : [];
      for (const row of rows.slice(0, 20)) {
        if (!row.recipientPhone) continue;
        try {
          await sendWhatsAppText({
            target: row.recipientPhone,
            text: row.body ?? row.subject ?? '',
            accountId: DEFAULT_ACCOUNT_ID,
          });
          await cloud.cloudMarkNotificationSent(row.id);
          log(`education notification delivered id=${row.id} kind=${row.kind} target=${row.recipientPhone}`);
        } catch (error) {
          log(`education notification send failed id=${row.id}: ${errorMessage?.(error) ?? error}`);
        }
      }
    } catch (error) {
      log(`education notification tick error: ${errorMessage?.(error) ?? error}`);
    } finally {
      notificationTickRunning = false;
    }
  }

  function startEducationScheduler() {
    const key = Symbol.for('lobster.accounting.educationTimer');
    if (globalThis[key]) clearInterval(globalThis[key]);
    globalThis[key] = setInterval(() => {
      void notificationTick();
    }, 5 * 60 * 1000);
    globalThis[key].unref?.();
  }

  return {
    handleEducationCommand,
    handleReceiptPhoto,
    startEducationScheduler,
  };
}
