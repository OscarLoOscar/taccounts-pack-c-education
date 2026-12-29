import fs from 'node:fs';
import path from 'node:path';
import { normalizePhone } from './access.mjs';
import {
  hkNowParts,
  isScheduleDue,
  parseScheduleCreate,
  recurringPeriodKey,
  recurringTargets,
  scheduleLabel,
  selectLatestInvoicePerTarget,
  upcomingRecurringDates,
} from './recurring.mjs';
import { parsePdfPath } from './documents.mjs';

export function quotedDocumentReference(text) {
  const value = String(text ?? '');
  const invoice = value.match(
    /\b(INV-\d{8}-\d{2,3}-\d{2}|INV-\d{8}-\d{2})\b/i,
  );
  if (invoice) {
    return { type: 'invoice', number: invoice[1].toUpperCase() };
  }
  const quote = value.match(
    /(?<![\w-])(\d{15}|\d{12})(?![\w-])/,
  );
  if (quote) {
    return { type: 'quote', number: quote[1] };
  }
  return null;
}


function recurringRecordGroup(record) {
  if (!record) return null;
  if (record.groupId) return String(record.groupId);
  const target = String(record.target ?? '').trim();
  return target.includes('@g.us') ? target : null;
}

function recurringRecordInGroup(record, groupId) {
  return !groupId || recurringRecordGroup(record) === groupId;
}

export function createRecurringCommands(deps) {
  const {
    runAcc,
    runAccText,
    sendWhatsAppMedia,
    sendWhatsAppText,
    chatTarget,
    currentGroupId,
    currentCompanyCode,
    log,
    errorMessage,
    DEFAULT_ACCOUNT_ID,
    money,
    ensureDir,
    persistGeneratedDocument,
    STATE_DIR,
    RECURRING_FILE,
  } = deps;

function loadRecurring() {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(RECURRING_FILE, 'utf8'),
    );
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveRecurring(state) {
  ensureDir();
  fs.writeFileSync(
    RECURRING_FILE,
    JSON.stringify(state, null, 2),
    { mode: 0o600 },
  );
  try {
    fs.chmodSync(RECURRING_FILE, 0o600);
  } catch {
    // Best-effort permissions.
  }
}

function newRecurringId() {
  return `rec_${Date.now()}_${Math.random()
    .toString(36)
    .slice(2, 7)}`;
}

async function resolveTemplateQuote(runAcc, company, doc) {
  if (doc.type === 'quote') return doc.number;
  const invoice = await runAcc([
    'invoice',
    'show',
    '--company',
    company,
    '--number',
    doc.number,
    '--json',
  ]);
  const quoteId = invoice?.invoice?.quote_id;
  if (!quoteId) {
    throw new Error('呢張 invoice 找唔到對應 quote。');
  }
  const rows = await runAcc([
    'quote',
    'list',
    '--company',
    company,
    '--json',
  ]);
  const row = (Array.isArray(rows) ? rows : []).find(
    (candidate) => candidate.id === quoteId,
  );
  if (!row?.number) {
    throw new Error('呢張 invoice 找唔到對應 quote number。');
  }
  return row.number;
}

function addDaysISO(date, days) {
  const [year, month, day] = String(date)
    .split('-')
    .map(Number);
  const value = new Date(
    Date.UTC(year, month - 1, day + Number(days || 0)),
  );
  return `${value.getUTCFullYear()}-${String(
    value.getUTCMonth() + 1,
  ).padStart(2, '0')}-${String(value.getUTCDate()).padStart(
    2,
    '0',
  )}`;
}

const recurringLocks = new Set();

function acquireRecurringFileLock(id) {
  ensureDir();
  const lockPath = path.join(STATE_DIR, `recurring-${id}.lock`);
  const tryCreate = () =>
    fs.writeFileSync(lockPath, String(process.pid), {
      mode: 0o600,
      flag: 'wx',
    });
  try {
    tryCreate();
    return lockPath;
  } catch {
    try {
      const stat = fs.statSync(lockPath);
      if (Date.now() - stat.mtimeMs > 10 * 60 * 1000) {
        fs.rmSync(lockPath, { force: true });
        tryCreate();
        return lockPath;
      }
    } catch {
      // Retry once below.
      try {
        tryCreate();
        return lockPath;
      } catch {
        // Already held.
      }
    }
    return null;
  }
}

function releaseRecurringFileLock(lockPath) {
  try {
    fs.rmSync(lockPath, { force: true });
  } catch {
    // Best effort.
  }
}

function normalizeRecurringRecord(record) {
  if (!Array.isArray(record.dmSubscribers)) {
    record.dmSubscribers = [];
  }
  if (record.groupId === undefined) {
    record.groupId = String(record.target ?? '').includes('@g.us')
      ? String(record.target)
      : null;
  }
  return record;
}

async function findCompanyGroup(company, accountId = DEFAULT_ACCOUNT_ID) {
  try {
    const result = await runAcc([
      'group',
      'find',
      '--company',
      company,
      '--account',
      accountId,
      '--json',
    ]);
    const groups = Array.isArray(result.groups) ? result.groups : [];
    if (groups.length === 1 && groups[0]?.groupJid) {
      return String(groups[0].groupJid);
    }
  } catch (error) {
    log(
      `recurring group lookup failed company=${company}: ${errorMessage(
        error,
      )}`,
    );
  }
  return '';
}

function subscriberPhone(ctx) {
  return normalizePhone(ctx?.senderPhone ?? '');
}

async function executeRecurring(
  id,
  options = {},
) {
  let state = loadRecurring();
  let record = state[id];
  if (!record) {
    throw new Error(`Recurring invoice not found: ${id}`);
  }
  normalizeRecurringRecord(record);
  const now = hkNowParts();
  const period = recurringPeriodKey(record.frequency, now);
  if (record.lastRunPeriod === period && !options.force) {
    return {
      text: `⏭️ 已經喺呢個期出過單：${record.lastInvoice ?? '-'}\n如要刻意再出，用 /自動出單 執行 ${id} 強制`,
    };
  }
  if (!options.manual && !isScheduleDue(record, now)) {
    return null;
  }
  if (recurringLocks.has(id)) {
    throw new Error('This recurring invoice is already running.');
  }
  recurringLocks.add(id);
  const fileLock = acquireRecurringFileLock(id);
  if (!fileLock) {
    recurringLocks.delete(id);
    return {
      text: `⏭️ Recurring ${id} is already running.`,
    };
  }

  try {
    const freshState = loadRecurring();
    const freshRecord = freshState[id];
    if (!freshRecord) {
      throw new Error(`Recurring invoice not found: ${id}`);
    }
    normalizeRecurringRecord(freshRecord);
    if (
      freshRecord.lastRunPeriod === period &&
      !options.force
    ) {
      return {
        text: `⏭️ 已經喺 period ${period} 出過單：${freshRecord.lastInvoice ?? '-'}`,
      };
    }
    state = freshState;
    record = freshRecord;
    let templateNumber = record.templateQuote;
    try {
      const rows = await runAcc([
        'quote',
        'list',
        '--company',
        record.company,
        '--json',
      ]);
      const latestForCustomer = Array.isArray(rows)
        ? rows.find(
            (row) => row.party_name === record.customer,
          )
        : null;
      if (latestForCustomer?.number) {
        templateNumber = latestForCustomer.number;
      }
    } catch {
      // Fall back to the stored template quote.
    }
    const template = await runAcc([
      'quote',
      'show',
      '--company',
      record.company,
      '--number',
      templateNumber,
      '--json',
    ]);
    record.templateQuote = templateNumber;
    const customer = template.party.name;
    const quoteDate = now.date;
    const dueDate = addDaysISO(
      quoteDate,
      record.dueDays ?? 30,
    );
    const args = [
      'quote',
      'new',
      '--company',
      record.company,
      '--customer',
      customer,
      '--date',
      quoteDate,
    ];
    for (const item of template.items) {
      const description = String(
        item.description ?? 'Service',
      ).replace(/\|/g, '/');
      const price = (item.unit_price_cents / 100).toFixed(
        2,
      );
      args.push(
        '--item',
        `${description}|${item.qty}|${price}|${
          item.account_code ?? '4100'
        }`,
      );
    }
    if (template.quotation.discount_cents > 0) {
      args.push(
        '--discount',
        (template.quotation.discount_cents / 100).toFixed(
          2,
        ),
      );
    }
    if (template.quotation.notes) {
      args.push('--notes', template.quotation.notes);
    }
    const quoteOut = await runAccText(args);
    const newQuote = quoteOut.match(
      /^Quote\s+(\d{15}|\d{12})/m,
    )?.[1];
    if (!newQuote) {
      throw new Error('建立 recurring quote 後找唔到 quote number。');
    }
    try {
      const quotePdfOut = await runAccText([
        'pdf',
        'quote',
        '--company',
        record.company,
        '--number',
        newQuote,
      ]);
      const quotePdfPath = parsePdfPath(quotePdfOut, 'quote');
      if (quotePdfPath) {
        await persistGeneratedDocument({
          company: record.company,
          type: 'quotation',
          number: newQuote,
          filePath: quotePdfPath,
        });
      }
    } catch (error) {
      log(
        `recurring quote pdf/upload failed quote=${newQuote}: ${errorMessage(
          error,
        )}`,
      );
    }

    await runAccText([
      'quote',
      'accept',
      '--company',
      record.company,
      '--number',
      newQuote,
    ]);
    const invoiceOut = await runAccText([
      'invoice',
      'issue',
      '--company',
      record.company,
      '--quote',
      newQuote,
      '--date',
      quoteDate,
      '--due',
      dueDate,
      '--pdf',
    ]);
    const invoice = invoiceOut.match(
      /^Invoice\s+(INV-\d{8}-\d{3}-\d{2}|INV-\d{8}-\d{2})/m,
    )?.[1];
    const pdfPath = invoiceOut.match(
      /^PDF:\s*(.+)$/m,
    )?.[1]?.trim();
    if (!invoice) {
      throw new Error('Recurring invoice issued 但找唔到 invoice number。');
    }
    if (
      !record.groupId &&
      !String(record.target ?? '').includes('@g.us')
    ) {
      const groupId = await findCompanyGroup(
        record.company,
        record.accountId ?? DEFAULT_ACCOUNT_ID,
      );
      if (groupId) record.groupId = groupId;
    }
    const targets = recurringTargets(record);
    const shouldSend = options.send !== false;
    const sentTargets = [];
    if (pdfPath && shouldSend) {
      for (const target of targets) {
        try {
          await sendWhatsAppMedia({
            target,
            mediaPath: pdfPath,
            caption: `🏢 ${record.company}｜自動發票 ${invoice}`,
            accountId: record.accountId ?? DEFAULT_ACCOUNT_ID,
          });
          sentTargets.push(target);
        } catch (error) {
          log(
            `recurring pdf send failed invoice=${invoice} target=${target}: ${errorMessage(
              error,
            )}`,
          );
        }
      }
    }
    if (pdfPath) {
      await persistGeneratedDocument({
        company: record.company,
        type: 'invoice',
        number: invoice,
        filePath: pdfPath,
      });
    }

    record.lastRunPeriod = period;
    record.lastRunAt = new Date().toISOString();
    record.lastInvoice = invoice;
    record.lastQuote = newQuote;
    record.lastError = null;
    record.retryAfter = 0;
    state[record.id] = record;
    saveRecurring(state);
    log(
      `recurring issued id=${record.id} period=${period} quote=${newQuote} invoice=${invoice}`,
    );
    return {
      text: `✅ Recurring invoice issued
- Period: ${period}
- Quote: ${newQuote}
- Invoice: ${invoice}
- Customer: ${customer}
- Total: ${money(
        template.quotation.total_cents,
      )}${
        sentTargets.length
          ? `\n- PDF: 已發送 (${sentTargets.length} 個目標)`
          : ''
      }`,
      invoice,
      quote: newQuote,
      customer,
      company: record.company,
      totalCents: template.quotation.total_cents,
      pdfPath,
      target: targets[0] ?? record.target,
      targets,
      sentTargets,
      accountId: record.accountId ?? DEFAULT_ACCOUNT_ID,
      period,
    };
  } catch (error) {
    record.lastError = errorMessage(error);
    record.lastAttemptAt = new Date().toISOString();
    record.retryAfter = Date.now() + 10 * 60 * 1000;
    state[record.id] = record;
    saveRecurring(state);
    throw error;
  } finally {
    recurringLocks.delete(id);
    releaseRecurringFileLock(fileLock);
  }
}

function recurringSubcommand(body) {
  return (
    String(body ?? '')
      .replace(/^\s*\/?recurring\b/i, '')
      .trim()
      .split(/\s+/)[0]
      ?.toLowerCase() ?? ''
  );
}

async function handleRecurringCommand(body, ctx, event, companyOverride = null) {
  const text = String(body ?? '')
    .replace(/^\s*\/?recurring\b/i, '')
    .trim();
  const tokens = text.split(/\s+/).filter(Boolean);
  const action = (tokens.shift() ?? 'help').toLowerCase();
  const state = loadRecurring();
  for (const record of Object.values(state)) {
    normalizeRecurringRecord(record);
  }

  if (action === 'help' || action === '') {
    return {
      text: `🔁 自動出單

/自動出單 新增 每月 1號 09:00 [到期日數]
/自動出單 新增 每月 1號 09:00
= 每月 1 號 09:00 自動出單。
  每月 1號 09:00 = 每月 1 號 09:00
  每週 週一 09:00 = 逢星期一
  每日 09:00 = 每日
  每年 3 1 09:00 = 每年 3 月 1 日
  [到期日數] = 發票到期日數（例如 30）
/自動出單 新增 每週 週一 09:00 [到期日數]
/自動出單 新增 每日 09:00 [到期日數]
/自動出單 新增 每年 3 1 09:00 [到期日數]
/自動出單 清單
/自動出單 執行 <報價號／發票號|編號> [強制]
/自動出單 暫停 <編號>
/自動出單 恢復 <編號>
/自動出單 刪除 <編號>
/自動出單 群組 <編號>        喺目標群組設定發送去向
/自動出單 私訊 開|關 [編號]    個人選擇收／唔收副本

預設發送去群組；個人可以另外開私訊副本。
先喺已出嘅報價／發票訊息回覆，再打 /自動出單 新增。
同一模板 + 排程唔會重複建立；重複新增會回現有編號。`,
    };
  }

  if (action === 'create') {
    const schedule = parseScheduleCreate(tokens.join(' '));
    if (schedule.error) return { text: schedule.error };
    const quotedText = String(
      event?.quotedText ?? ctx?.quotedText ?? '',
    ).trim();
    const quotedDoc = quotedDocumentReference(quotedText);
    if (!quotedDoc) {
      return {
        text: '請喺已出嘅報價／發票訊息回覆：\n/自動出單 新增 每月 1號 09:00',
      };
    }
    const company = companyOverride || (await currentCompanyCode());
    let templateNumber;
    try {
      templateNumber = await resolveTemplateQuote(
        runAcc,
        company,
        quotedDoc,
      );
    } catch (error) {
      return {
        text: `搵唔到 ${quotedDoc.number} 嘅 template quote：${errorMessage(
          error,
        )}`,
      };
    }
    const template = await runAcc([
      'quote',
      'show',
      '--company',
      company,
      '--number',
      templateNumber,
      '--json',
    ]);
    const scheduleKey = (value) =>
      [
        value.frequency,
        value.day ?? '',
        value.weekday ?? '',
        value.time,
        value.dueDays ?? 30,
      ].join('|');
    const duplicate = Object.values(state).find(
      (existing) =>
        existing.status !== 'deleted' &&
        existing.templateQuote === templateNumber &&
        scheduleKey(existing) === scheduleKey(schedule),
    );
    if (duplicate) {
      return {
        text: `⏭️ 已經有此自動出單
- 編號: ${duplicate.id}
- 來源: ${
          duplicate.sourceNumber || duplicate.templateQuote
        }
- 排程: ${scheduleLabel(duplicate)}
要即時出單：/自動出單 執行 ${duplicate.id}
要改排程：先 /自動出單 刪除 ${duplicate.id}`,
      };
    }
    const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;
    let groupId = currentGroupId(ctx, event);
    if (!groupId) {
      groupId = await findCompanyGroup(company, accountId);
    }
    const target = groupId || chatTarget(ctx, event);
    if (!target) {
      return { text: '⚠️ 搵唔到發送目標。' };
    }
    const id = newRecurringId();
    const record = {
      id,
      company,
      target,
      groupId: groupId || null,
      dmSubscribers: [],
      accountId,
      templateQuote: templateNumber,
      sourceNumber: quotedDoc.number,
      sourceType: quotedDoc.type,
      customer: template.party.name,
      totalCents: template.quotation.total_cents,
      ...schedule,
      status: 'active',
      createdAt: new Date().toISOString(),
      lastRunPeriod: null,
      lastRunAt: null,
      lastQuote: null,
      lastInvoice: null,
      lastError: null,
      retryAfter: 0,
    };
    state[id] = record;
    saveRecurring(state);
    log(
      `recurring created id=${id} source=${quotedDoc.number} template=${templateNumber} frequency=${schedule.frequency}`,
    );
    return {
      text: `✅ Recurring invoice created
- ID: ${id}
- Source: ${quotedDoc.type} ${quotedDoc.number}
- Template: ${templateNumber} — ${template.party.name} — ${money(
        template.quotation.total_cents,
      )}
- Schedule: ${scheduleLabel(record)}
- Due: ${record.dueDays} days
- Send to: ${
        record.groupId
          ? `group ${record.groupId}`
          : '⚠️ 未設定群組（喺目標群組打 /自動出單 群組 ' +
            id +
            '）'
      }
- 私訊副本：預設關閉；個人可打 /自動出單 私訊 開
- Action: 新 quote → accept → issue invoice → PDF → send

同一 period 只會出一次。
測試即刻出：/自動出單 執行 ${quotedDoc.number}`,
    };
  }

  if (action === 'list') {
    const activeCompany =
      companyOverride || (await currentCompanyCode());
    const scopedGroupId = currentGroupId(ctx, event);
    const allRecords = Object.values(state);
    const records = scopedGroupId
      ? allRecords.filter((record) => {
          const recordGroup =
            record.groupId ||
            (String(record.target ?? '').includes('@g.us')
              ? String(record.target).trim()
              : null);
          return recordGroup === scopedGroupId;
        })
      : allRecords;
    if (!records.length) {
      return {
        text: scopedGroupId
          ? '呢個群組未有任何自動出單。'
          : '未有任何自動出單。',
      };
    }
    const blocks = [];
    for (const record of records) {
      const recordCompany = record.company || activeCompany;
      let itemCount = '-';
      if (recordCompany && record.templateQuote) {
        try {
          const template = await runAcc([
            'quote',
            'show',
            '--company',
            recordCompany,
            '--number',
            record.templateQuote,
            '--json',
          ]);
          itemCount = Array.isArray(template.items)
            ? String(template.items.length)
            : '-';
        } catch {
          itemCount = '-';
        }
      }
      const summaryLine =
        record.frequency === 'daily'
          ? 'Daily Sent'
          : record.frequency === 'weekly'
            ? 'Weekly Sent'
            : '';
      if (record.status !== 'active') {
        blocks.push({
          sort: '9999-12-31',
          lines: [
            summaryLine || 'Date: -',
            `recurring-id: ${record.id}`,
            `Status: [${record.status}]`,
            `number(s) of items: ${itemCount}`,
          ],
        });
        continue;
      }
      const dates = upcomingRecurringDates(record, {
        months: 3,
      });
      if (summaryLine) {
        blocks.push({
          sort: dates[0] ?? '9999-12-31',
          lines: [
            summaryLine,
            `recurring-id: ${record.id}`,
            `Status: [${record.status}]`,
            `number(s) of items: ${itemCount}`,
          ],
        });
        continue;
      }
      for (const date of dates) {
        blocks.push({
          sort: date,
          lines: [
            `Date: ${date}`,
            `recurring-id: ${record.id}`,
            `Status: [${record.status}]`,
            `number(s) of items: ${itemCount}`,
          ],
        });
      }
    }
    if (!blocks.length) {
      return {
        text: '未來 3 個月未有任何自動出單。',
      };
    }
    blocks.sort(
      (a, b) =>
        a.sort.localeCompare(b.sort) ||
        a.lines[1].localeCompare(b.lines[1]),
    );
    return {
      text: [
        scopedGroupId
          ? '🔁 自動出單 — 呢個群組（未來 3 個月）'
          : '🔁 自動出單 — 全公司（未來 3 個月）',
        ...blocks.flatMap((block) => ['', ...block.lines]),
      ].join('\n'),
    };
  }

  if (action === 'run') {
    const requested = tokens[0];
    if (!requested) {
      return {
        text: '用法：/自動出單 執行 <報價號／發票號|編號> [強制]',
      };
    }
    const scopedGroupId = currentGroupId(ctx, event);
    let id =
      state[requested] &&
      recurringRecordInGroup(state[requested], scopedGroupId)
        ? requested
        : null;
    if (!id) {
      const matches = Object.entries(state).filter(
        ([, record]) =>
          recurringRecordInGroup(record, scopedGroupId) &&
          (record.sourceNumber === requested ||
            record.templateQuote === requested),
      );
      if (matches.length === 1) id = matches[0][0];
    }
    if (!id) {
      const records = Object.values(state).filter((record) =>
        recurringRecordInGroup(record, scopedGroupId),
      );
      if (!records.length) {
        return {
          text: scopedGroupId
            ? '呢個群組未有任何自動出單。\n\n先喺已出嘅報價／發票訊息回覆，再打：/自動出單 新增 每月 1號 09:00'
            : '未有任何自動出單。\n\n先喺已出嘅報價／發票訊息回覆，再打：/自動出單 新增 每月 1號 09:00',
        };
      }
      const counts = new Map();
      for (const record of records) {
        const doc =
          record.sourceNumber ||
          record.templateQuote ||
          record.id;
        counts.set(doc, (counts.get(doc) ?? 0) + 1);
      }
      const available = records.map((record) => {
        const doc =
          record.sourceNumber ||
          record.templateQuote ||
          record.id;
        return counts.get(doc) > 1
          ? `- ${doc}（${record.id}）`
          : `- ${doc}`;
      });
      return {
        text: `搵唔到自動出單編號：${requested}\n\n可用編號：\n${available.join(
          '\n',
        )}`,
      };
    }
    try {
      const result = await executeRecurring(id, {
        manual: true,
        force: tokens.includes('force'),
      });
      return result ?? {
        text: `⏭️ 未夠鐘，或者已經喺呢個 period 出過。`,
      };
    } catch (error) {
      return {
        text: `❌ 自動出單失敗：${errorMessage(error)}`,
      };
    }
  }

  if (action === 'group') {
    const id = tokens[0];
    if (!id) {
      return {
        text: '用法：喺目標群組打 /自動出單 群組 <編號>，或 /自動出單 群組 <編號> <群組編號>',
      };
    }
    const scopedGroupId = currentGroupId(ctx, event);
    const record = state[id];
    if (!record || !recurringRecordInGroup(record, scopedGroupId)) {
      return { text: `搵唔到自動出單：${id}` };
    }
    const provided = String(tokens[1] ?? '').trim();
    if (provided.toLowerCase() === 'off') {
      record.groupId = null;
      saveRecurring(state);
      return {
        text: `✅ ${id} 已清除 group 發送去向（會用建立時嘅 chat／DM）`,
      };
    }
    const groupId = provided || currentGroupId(ctx, event);
    if (!groupId || !groupId.endsWith('@g.us')) {
      return {
        text: '⚠️ 請喺目標 WhatsApp 群組入面打 /自動出單 群組 <編號>，或提供群組編號（...@g.us）。',
      };
    }
    record.groupId = groupId;
    record.target = groupId;
    saveRecurring(state);
    return {
      text: `✅ ${id} 發送去向：${groupId}\n個人要收私訊副本就打 /自動出單 私訊 開 ${id}`,
    };
  }

  if (action === 'dm' || action === 'notify') {
    const mode = String(tokens[0] ?? '').toLowerCase();
    if (!['on', 'off'].includes(mode)) {
      return { text: '用法：/自動出單 私訊 開|關 [編號]' };
    }
    const subscriber = subscriberPhone(ctx, event);
    if (!subscriber) {
      return { text: '⚠️ 搵唔到你嘅電話號碼，請喺 WhatsApp 再試。' };
    }
    const id = tokens[1];
    const scopedGroupId = currentGroupId(ctx, event);
    let records;
    if (id) {
      if (
        !state[id] ||
        !recurringRecordInGroup(state[id], scopedGroupId)
      ) {
        return { text: `搵唔到自動出單：${id}` };
      }
      records = [state[id]];
    } else {
      const company =
        companyOverride || (await currentCompanyCode());
      records = Object.values(state).filter(
        (record) =>
          (!company || record.company === company) &&
          recurringRecordInGroup(record, scopedGroupId),
      );
    }
    if (!records.length) {
      return { text: '未有任何自動出單。' };
    }
    for (const record of records) {
      const subscribers = new Set(record.dmSubscribers ?? []);
      if (mode === 'on') subscribers.add(subscriber);
      else subscribers.delete(subscriber);
      record.dmSubscribers = [...subscribers];
    }
    saveRecurring(state);
    return {
      text: `✅ 已${mode === 'on' ? '開啟' : '關閉'} DM copy（${records.length} 個 recurring）\n電話：+${subscriber}`,
    };
  }

  if (['pause', 'resume', 'delete'].includes(action)) {
    const id = tokens[0];
    const scopedGroupId = currentGroupId(ctx, event);
    if (
      !id ||
      !state[id] ||
      !recurringRecordInGroup(state[id], scopedGroupId)
    ) {
      return { text: `搵唔到 recurring invoice：${id ?? '-'}` };
    }
    if (action === 'delete') {
      delete state[id];
      saveRecurring(state);
      return { text: `🗑️ 已刪除 recurring invoice ${id}` };
    }
    state[id].status =
      action === 'pause' ? 'paused' : 'active';
    state[id].retryAfter = 0;
    saveRecurring(state);
    return {
      text: `✅ ${id} 已${action === 'pause' ? '暫停' : '恢復'}`,
    };
  }

  return {
    text: '用法：/自動出單 新增 | 清單 | 執行 | 暫停 | 恢復 | 刪除',
  };
}

let recurringRunning = false;

async function recurringTick() {
  if (recurringRunning) return;
  recurringRunning = true;
  try {
    const state = loadRecurring();
    const now = hkNowParts();
    const deliveries = [];
    for (const record of Object.values(state)) {
      if (!isScheduleDue(record, now)) continue;
      const period = recurringPeriodKey(
        record.frequency,
        now,
      );
      if (record.lastRunPeriod === period) continue;
      try {
        const result = await executeRecurring(record.id, {
          manual: false,
          send: false,
        });
        if (result?.pdfPath && result?.invoice) {
          const targets =
            Array.isArray(result.targets) && result.targets.length
              ? result.targets
              : [result.target].filter(Boolean);
          for (const target of targets) {
            deliveries.push({ ...result, target });
          }
        }
      } catch (error) {
        log(
          `recurring tick failed id=${record.id}: ${errorMessage(
            error,
          )}`,
        );
      }
    }

    // One notification per target/account/period: send only the latest invoice.
    for (const delivery of selectLatestInvoicePerTarget(deliveries)) {
      try {
        await sendWhatsAppMedia({
          target: delivery.target,
          mediaPath: delivery.pdfPath,
          caption: `🏢 ${delivery.company ?? ''}｜自動發票 ${delivery.invoice}`,
          accountId: delivery.accountId,
        });
        log(
          `recurring latest pdf sent target=${delivery.target} invoice=${delivery.invoice} period=${delivery.period}`,
        );
      } catch (error) {
        log(
          `recurring latest pdf send failed invoice=${delivery.invoice}: ${errorMessage(error)}`,
        );
      }
    }
  } catch (error) {
    log(`recurring scheduler error: ${errorMessage(error)}`);
  } finally {
    recurringRunning = false;
  }
}

function startRecurringScheduler() {
  const key = Symbol.for(
    'lobster.accounting.recurringTimer',
  );
  if (globalThis[key]) clearInterval(globalThis[key]);
  globalThis[key] = setInterval(() => {
    void recurringTick();
  }, 30_000);
  globalThis[key].unref?.();
}

  return {
    handleRecurringCommand,
    startRecurringScheduler,
    recurringSubcommand,
  };
}
