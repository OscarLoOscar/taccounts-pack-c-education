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
    '/收據核對 確認 <編號> — 確認入帳（Dr Bank / Cr AR）＋收據 PDF',
    '/收據核對 配單 <編號> <發票號> — 人手配對學費單',
    '/收據核對 拒絕 <編號> — 拒絕收據（不入帳）',
    '',
    '👩‍🏫 課堂',
    '/點名 <班別> <日期> <學生:present|absent|late|leave> ...',
    '/點名 統計 <學生> — 出席統計',
    '/請假 <報讀編號> <日期> [原因]',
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
  return /(?:學費收據|收據核對|學費入數|交學費|tuition\s*receipt)/i.test(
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
    const allowed = readActions.has(action)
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

    const company = await resolveCompany(options);
    if (!company) {
      return { text: '此群組未綁定公司，請先由 會計 / ITE 用 /群組 綁定。' };
    }
    const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;
    const target = chatTarget(ctx, event);

    const acc = (args) => runAcc(['education', ...args, '--company', company, '--json']);

    try {
      if (action === 'list') {
        const period = tokens[0];
        const result = await acc([
          'tuition',
          'list',
          ...(period ? ['--period', period] : []),
        ]);
        const rows = Array.isArray(result?.invoices) ? result.invoices : [];
        if (!rows.length) return { text: '📄 暫無學費單。' };
        const lines = [`📄 學費單（${company}${period ? ` · ${period}` : ''}）`];
        for (const row of rows.slice(0, 20)) {
          lines.push(
            `- ${row.invoice_number ?? '(pending)'}｜${row.student_name}｜${row.course_name}｜${row.period}｜${row.status}｜HK$${(row.total_cents / 100).toFixed(2)}（欠 HK$${(row.balance_cents / 100).toFixed(2)}）`,
          );
        }
        const summary = result?.summary ?? {};
        if (summary.count !== undefined) {
          lines.push(
            `合計：${summary.count} 張，應收 HK$${((summary.totalOutstandingCents ?? 0) / 100).toFixed(2)}`,
          );
        }
        return { text: lines.join('\n') };
      }

      if (action === 'generate') {
        const period = tokens[0];
        if (!period) {
          return { text: '用法：/學費 出單 YYYY-MM（或學期名稱）' };
        }
        const result = await acc(['tuition', 'generate', '--period', period, '--pdf']);
        const created = Array.isArray(result?.created) ? result.created : [];
        const existing = Array.isArray(result?.existing) ? result.existing : [];
        const errors = Array.isArray(result?.errors) ? result.errors : [];
        let sent = 0;
        for (const row of created) {
          const pdfPath = result?.pdfPaths?.find?.(
            (item) => item.id === row.invoice_number,
          )?.pdf;
          if (await sendPdf(target, pdfPath, `📄 學費單 ${row.invoice_number}｜${row.student_name}`, accountId)) {
            sent += 1;
          }
        }
        const lines = [
          `✅ 學費出單 ${period}`,
          `- 新出：${created.length}`,
          `- 已存在：${existing.length}`,
          `- 錯誤：${errors.length}`,
        ];
        for (const row of created.slice(0, 10)) {
          lines.push(
            `  ${row.invoice_number} ${row.student_name} HK$${(row.total_cents / 100).toFixed(2)}`,
          );
        }
        if (sent) lines.push(`PDF 已發送：${sent}`);
        for (const err of errors.slice(0, 5)) {
          lines.push(`  ⚠️ ${err.student_name}: ${err.error}`);
        }
        return { text: lines.join('\n') };
      }

      if (action === 'show') {
        const ref = tokens[0];
        if (!ref) return { text: '用法：/學費 睇 <發票號>' };
        const result = await acc(['tuition', 'show', '--ref', ref, '--pdf']);
        const row = result?.tuitionInvoice ?? {};
        await sendPdf(
          target,
          result?.pdfPath,
          `📄 學費單 ${row.invoice_number ?? ref}｜${row.student_name ?? ''}`,
          accountId,
        );
        return {
          text: [
            `📄 ${row.invoice_number ?? ref}`,
            `學生：${row.student_name ?? '-'}`,
            `課程：${row.course_name ?? '-'}${row.class_name ? `（${row.class_name}）` : ''}`,
            `期別：${row.period ?? '-'}`,
            `狀態：${row.status ?? '-'}`,
            `金額：HK$${((row.total_cents ?? 0) / 100).toFixed(2)}（尚欠 HK$${((row.balance_cents ?? 0) / 100).toFixed(2)}）`,
            result?.pdfPath ? 'PDF 已發送。' : '',
          ]
            .filter(Boolean)
            .join('\n'),
        };
      }

      if (action === 'overdue') {
        const result = await acc(['reminder', 'message']);
        const messages = Array.isArray(result?.messages) ? result.messages : [];
        if (!messages.length) return { text: '✅ 暫無未交學費。' };
        const blocks = messages.slice(0, 5).map((item) => item.message);
        if (messages.length > 5) blocks.push(`… 另有 ${messages.length - 5} 張未交學費`);
        return { text: blocks.join('\n\n') };
      }

      if (action === 'remind') {
        const result = await acc(['reminder', 'queue']);
        return {
          text: `🔔 催繳提醒：已排隊 ${Array.isArray(result?.created) ? result.created.length : 0}，之前已排 ${result?.skipped ?? 0}`,
        };
      }

      if (action === 'receipt') {
        const file = tokens[0];
        if (!file) return { text: '用法：影相 caption 打「學費收據」，或 /收據核對 掃描 <檔案路徑>' };
        const result = await acc(['receipt', 'ingest', '--file', file]);
        const row = result?.receipt ?? {};
        const lines = [
          `🧾 收據核對 ${row.id ?? ''}`,
          `狀態：${row.status ?? '-'}`,
          `金額：HK$${((row.amount_cents ?? 0) / 100).toFixed(2)}｜日期：${row.payment_date ?? '-'}`,
          `配對：${row.invoice_number ?? '未配對'}（${result?.match?.method ?? row.match_method ?? '-'}）`,
        ];
        if (row.status === 'pending') {
          lines.push(`回覆：/收據核對 確認 ${row.id}`);
        } else if (row.status === 'needs_review') {
          lines.push(`請人手配對：/收據核對 配單 ${row.id} <發票號>`);
        }
        return { text: lines.join('\n') };
      }

      if (action === 'receipt-list') {
        const result = await acc([
          'receipt',
          'list',
          ...(tokens[0] ? ['--status', tokens[0]] : []),
        ]);
        const rows = Array.isArray(result?.receipts) ? result.receipts : [];
        if (!rows.length) return { text: '🧾 暫無收據核對記錄。' };
        return {
          text: [
            '🧾 收據核對',
            ...rows.slice(0, 15).map(
              (row) =>
                `- ${row.id}｜${row.status}｜HK$${(row.amount_cents / 100).toFixed(2)}｜${row.invoice_number ?? '-'}｜${row.payer_name ?? '-'}`,
            ),
          ].join('\n'),
        };
      }

      if (action === 'receipt-confirm') {
        const id = tokens[0];
        if (!id) return { text: '用法：/收據核對 確認 <編號>' };
        const result = await acc(['receipt', 'confirm', '--id', id, '--pdf']);
        await sendPdf(
          target,
          result?.receiptPdfPath,
          `🧾 學費收據 ${result?.paymentNumber ?? ''}｜${result?.invoiceNumber ?? ''}`,
          accountId,
        );
        return {
          text: [
            `✅ 已確認收據 ${id}`,
            `- 付款：${result?.paymentNumber ?? '-'}`,
            `- 學費單：${result?.invoiceNumber ?? '-'}`,
            result?.receiptPdfPath ? '- 收據 PDF 已發送' : '',
            result?.pdfError ? `- PDF 失敗：${result.pdfError}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
        };
      }

      if (action === 'receipt-reject') {
        const id = tokens[0];
        if (!id) return { text: '用法：/收據核對 拒絕 <編號>' };
        await acc(['receipt', 'reject', '--id', id]);
        return { text: `🗑️ 已拒絕收據 ${id}（未入帳）` };
      }

      if (action === 'receipt-attach') {
        const [id, invoice] = tokens;
        if (!id || !invoice) return { text: '用法：/收據核對 配單 <編號> <發票號>' };
        const result = await acc(['receipt', 'attach', '--id', id, '--invoice', invoice]);
        return {
          text: `✅ 收據 ${id} 已配對 ${result?.receipt?.invoice_number ?? invoice}，請打 /收據核對 確認 ${id}`,
        };
      }

      if (action === 'attendance') {
        const summaryIndex = tokens.indexOf('統計');
        if (summaryIndex >= 0) {
          const student = tokens[summaryIndex + 1];
          const result = await acc([
            'attendance',
            'summary',
            ...(student ? ['--student', student] : []),
          ]);
          const s = result?.summary ?? {};
          return {
            text: `📊 出席統計：出席 ${s.present ?? 0}、遲到 ${s.late ?? 0}、缺席 ${s.absent ?? 0}、請假 ${s.leave ?? 0}、補堂 ${s.makeup ?? 0}（出席率 ${((s.attendanceRate ?? 0) * 100).toFixed(1)}%）`,
          };
        }
        if (tokens[0] === '清單') {
          const result = await acc(['attendance', 'list']);
          const rows = Array.isArray(result?.attendance) ? result.attendance : [];
          if (!rows.length) return { text: '📋 暫無點名紀錄。' };
          return {
            text: [
              '📋 點名紀錄',
              ...rows.slice(0, 20).map(
                (row) => `- ${row.session_date} ${row.student_name} ${row.status}`,
              ),
            ].join('\n'),
          };
        }
        const [classRef, date, ...entries] = tokens;
        if (!classRef || !date || !entries.length) {
          return { text: '用法：/點名 <班別> <YYYY-MM-DD> <學生:present|absent|late|leave> ...' };
        }
        const args = ['attendance', 'roll', '--class', classRef, '--date', date];
        for (const entry of entries) args.push('--entry', entry);
        const result = await acc(args);
        return {
          text: `✅ 已點名 ${result?.klass?.code ?? classRef} ${result?.sessionDate ?? date}（${result?.records?.length ?? 0} 人）`,
        };
      }

      if (action === 'leave') {
        const [enrollment, date, ...reason] = tokens;
        if (!enrollment || !date) return { text: '用法：/請假 <報讀編號> <YYYY-MM-DD> [原因]' };
        const args = ['leave', 'record', '--enrollment', enrollment, '--date', date];
        if (reason.length) args.push('--reason', reason.join(' '));
        await acc(args);
        return { text: `✅ 已記錄請假：${enrollment} ${date}` };
      }

      if (action === 'makeup-schedule') {
        const [enrollment, original, makeup] = tokens;
        if (!enrollment || !original || !makeup) {
          return { text: '用法：/補堂 安排 <報讀編號> <原堂日期> <補堂日期>' };
        }
        const result = await acc([
          'makeup',
          'schedule',
          '--enrollment',
          enrollment,
          '--original',
          original,
          '--makeup',
          makeup,
        ]);
        return { text: `✅ 已安排補堂 ${result?.makeup?.id ?? ''}：${original} → ${makeup}` };
      }

      if (action === 'makeup-complete') {
        const id = tokens[0];
        if (!id) return { text: '用法：/補堂 完成 <編號>' };
        await acc(['makeup', 'complete', '--id', id]);
        return { text: `✅ 補堂 ${id} 已完成` };
      }

      if (action === 'makeup-cancel') {
        const id = tokens[0];
        if (!id) return { text: '用法：/補堂 取消 <編號>' };
        await acc(['makeup', 'cancel', '--id', id]);
        return { text: `🗑️ 補堂 ${id} 已取消` };
      }

      if (action === 'makeup-list') {
        const result = await acc([
          'makeup',
          'list',
          ...(tokens[0] ? ['--enrollment', tokens[0]] : []),
        ]);
        const rows = Array.isArray(result?.makeups) ? result.makeups : [];
        if (!rows.length) return { text: '🧩 暫無補堂紀錄。' };
        return {
          text: [
            '🧩 補堂',
            ...rows.slice(0, 15).map(
              (row) =>
                `- ${row.id}｜${row.student_name}｜${row.original_date ?? '-'} → ${row.makeup_date}｜${row.status}`,
            ),
          ].join('\n'),
        };
      }

      if (action === 'class-remind') {
        const [classRef, date] = tokens;
        if (!classRef || !date) return { text: '用法：/教育 上堂提醒 <班別> <YYYY-MM-DD>' };
        const result = await acc(['remind-class', '--class', classRef, '--date', date, '--queue']);
        return {
          text: `📣 上堂提醒已排隊 ${Array.isArray(result?.created) ? result.created.length : 0} 位家長（${classRef} ${date}）`,
        };
      }

      if (action === 'statement') {
        const [party, month] = tokens;
        if (!party || !month) {
          return { text: '用法：/家長對帳單 <學生／家長> <YYYY-MM>' };
        }
        const result = await acc(['statement', 'parent', '--party', party, '--month', month]);
        await sendPdf(target, result?.pdfPath, `📄 家長對帳單 ${party} ${month}`, accountId);
        return {
          text: `✅ 已產生家長對帳單 ${month}${result?.pdfPath ? '，PDF 已發送' : ''}`,
        };
      }

      if (action === 'timetable') {
        const classRef = tokens[0];
        const result = await acc([
          'timetable',
          'pdf',
          ...(classRef ? ['--class', classRef] : []),
        ]);
        await sendPdf(target, result?.pdfPath, `🗓️ 時間表${classRef ? ` ${classRef}` : ''}`, accountId);
        return {
          text: `✅ 已產生時間表 PDF（${result?.entries?.length ?? 0} 個班別）`,
        };
      }

      if (action === 'student-list') {
        const result = await acc(['student', 'list']);
        const rows = Array.isArray(result?.students) ? result.students : [];
        if (!rows.length) return { text: '👨‍🎓 暫無學生。' };
        return {
          text: [
            `👨‍🎓 學生（${company}）`,
            ...rows.slice(0, 20).map(
              (row) =>
                `- ${row.student_no} ${row.name}｜${row.guardian_name ?? '-'}｜${row.guardian_whatsapp ?? '-'}`,
            ),
          ].join('\n'),
        };
      }

      if (action === 'student-show') {
        const ref = tokens[0];
        if (!ref) return { text: '用法：/學生 睇 <學生編號或名>' };
        const result = await acc(['student', 'show', '--student', ref]);
        const row = result?.student ?? {};
        return {
          text: [
            `👨‍🎓 ${row.student_no ?? ''} ${row.name ?? ref}`,
            `狀態：${row.status ?? '-'}`,
            `家長：${(result?.guardians ?? []).map((g) => `${g.guardian?.name} ${g.guardian?.whatsapp_phone ?? ''}`).join('、') || '-'}`,
            `報讀：${(result?.enrollments ?? []).map((e) => `${e.course_name} [${e.status}]`).join('、') || '-'}`,
          ].join('\n'),
        };
      }

      if (action === 'student-add') {
        const [name, guardianName, guardianPhone] = tokens;
        if (!name) return { text: '用法：/學生 新增 <學生名> [家長名] [電話]' };
        const args = ['student', 'add', '--name', name];
        if (guardianName) args.push('--guardian-name', guardianName);
        if (guardianPhone) args.push('--guardian-phone', guardianPhone);
        const result = await acc(args);
        return {
          text: `✅ 已新增學生 ${result?.student?.student_no ?? ''} ${result?.student?.name ?? name}`,
        };
      }

      if (action === 'course-list') {
        const result = await acc(['course', 'list']);
        const rows = Array.isArray(result?.courses) ? result.courses : [];
        if (!rows.length) return { text: '📚 暫無課程。' };
        return {
          text: [
            '📚 課程',
            ...rows.slice(0, 20).map(
              (row) =>
                `- ${row.code} ${row.name}｜${row.plan_type}｜HK$${(row.fee_cents / 100).toFixed(2)}`,
            ),
          ].join('\n'),
        };
      }

      if (action === 'class-list') {
        const result = await acc(['class', 'list']);
        const rows = Array.isArray(result?.classes) ? result.classes : [];
        if (!rows.length) return { text: '🏫 暫無班別。' };
        return {
          text: [
            '🏫 班別',
            ...rows.slice(0, 20).map(
              (row) =>
                `- ${row.code} ${row.name}｜${row.course_name}｜${row.tutor_name ?? '-'}｜${row.schedules?.length ?? 0} 堂`,
            ),
          ].join('\n'),
        };
      }

      if (action === 'enroll') {
        const [student, course, klass] = tokens;
        if (!student || !course) return { text: '用法：/報讀 <學生> <課程> [班別]' };
        const args = ['enroll', '--student', student, '--course', course];
        if (klass) args.push('--class', klass);
        const result = await acc(args);
        const row = result?.enrollment ?? {};
        return {
          text: `✅ 已報讀 ${row.enrollment_no ?? ''}：${row.student_name ?? student} → ${row.course_name ?? course}（淨額 HK$${((row.net_fee_cents ?? 0) / 100).toFixed(2)}）`,
        };
      }

      if (action === 'notification-list') {
        const result = await acc([
          'notification',
          'list',
          ...(tokens[0] ? ['--status', tokens[0]] : []),
        ]);
        const rows = Array.isArray(result?.notifications) ? result.notifications : [];
        if (!rows.length) return { text: '📣 暫無通知。' };
        return {
          text: [
            '📣 家長通知',
            ...rows.slice(0, 15).map(
              (row) =>
                `- ${row.id}｜${row.kind}｜${row.status}｜${row.recipient_phone ?? '-'}`,
            ),
          ].join('\n'),
        };
      }

      if (action === 'sent') {
        const id = tokens[0];
        if (!id) return { text: '用法：/家長通知 已發 <編號>' };
        await acc(['notification', 'sent', '--id', id]);
        return { text: `✅ 通知 ${id} 已標記發送` };
      }

      if (action === 'tutor-list') {
        const result = await acc(['tutor', 'list']);
        const rows = Array.isArray(result?.tutors) ? result.tutors : [];
        if (!rows.length) return { text: '👩‍🏫 暫無導師。' };
        return {
          text: [
            '👩‍🏫 導師',
            ...rows.map((row) => `- ${row.tutor_no} ${row.name}｜${row.phone ?? '-'}`),
          ].join('\n'),
        };
      }

      if (action === 'tutor-add') {
        const name = tokens.join(' ').trim();
        if (!name) return { text: '用法：/導師 新增 <名稱>' };
        const result = await acc(['tutor', 'add', '--name', name]);
        return {
          text: `✅ 已新增導師 ${result?.tutor?.tutor_no ?? ''} ${result?.tutor?.name ?? name}`,
        };
      }

      if (action === 'course-add') {
        const [name, fee] = tokens;
        if (!name || !fee) return { text: '用法：/課程 新增 <名稱> <每月學費>' };
        const result = await acc(['course', 'add', '--name', name, '--fee', fee]);
        return {
          text: `✅ 已新增課程 ${result?.course?.code ?? ''} ${result?.course?.name ?? name}`,
        };
      }

      if (action === 'class-add') {
        const [course, name] = tokens;
        if (!course || !name) return { text: '用法：/班別 新增 <課程> <班名>' };
        const result = await acc(['class', 'add', '--course', course, '--name', name]);
        return {
          text: `✅ 已新增班別 ${result?.class?.code ?? ''} ${result?.class?.name ?? name}`,
        };
      }

      return { text: usage() };
    } catch (error) {
      log(`education command failed action=${action}: ${error?.message ?? error}`);
      return { text: `❌ 教育指令失敗：${error?.message ?? error}` };
    }
  }

  async function handleReceiptPhoto({ company, imagePath, target, accountId, actorUserId }) {
    if (!company) return { text: '此群組未綁定公司，無法核對學費收據。' };
    if (!imagePath) {
      return { text: '⚠️ 搵唔到收據相片，請再上傳一次。' };
    }
    try {
      const result = await runAcc([
        'education',
        'receipt',
        'ingest',
        '--company',
        company,
        '--file',
        imagePath,
        '--json',
      ]);
      const row = result?.receipt ?? {};
      if (result?.duplicate) {
        return { text: `♻️ 呢張收據已入過系統（${row.id ?? '-'}，${row.status ?? '-'}）。` };
      }
      await sendWhatsAppText({
        target,
        accountId: accountId ?? DEFAULT_ACCOUNT_ID,
        text: '⏳ 已收到學費收據，正在配對，請稍等…',
      }).catch(() => {});
      const lines = [
        `🧾 學費收據核對 ${row.id ?? ''}`,
        `金額：HK$${((row.amount_cents ?? 0) / 100).toFixed(2)}｜日期：${row.payment_date ?? '-'}`,
        row.payer_name ? `付款人：${row.payer_name}` : null,
        `配對學費單：${row.invoice_number ?? '未配對'}（${result?.match?.method ?? '-'}）`,
      ].filter(Boolean);
      if (row.status === 'pending') {
        lines.push(`[會計/管理員] 回覆：/收據核對 確認 ${row.id} 以入帳及出收據 PDF`);
      } else if (row.status === 'needs_review') {
        lines.push(`[會計/管理員] 請人手配對：/收據核對 配單 ${row.id} <發票號>`);
      }
      return { text: lines.join('\n') };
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
      const company = await currentCompanyCode();
      const pending = await runAcc([
        'education',
        'notification',
        'list',
        '--company',
        company,
        '--status',
        'pending',
        '--json',
      ]).catch(() => ({ notifications: [] }));
      const rows = Array.isArray(pending?.notifications) ? pending.notifications : [];
      for (const row of rows.slice(0, 20)) {
        if (!row.recipient_phone) continue;
        try {
          await sendWhatsAppText({
            target: row.recipient_phone,
            text: row.message,
            accountId: DEFAULT_ACCOUNT_ID,
          });
          await runAcc([
            'education',
            'notification',
            'sent',
            '--company',
            company,
            '--id',
            row.id,
            '--json',
          ]);
          log(`education notification delivered id=${row.id} kind=${row.kind} target=${row.recipient_phone}`);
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
