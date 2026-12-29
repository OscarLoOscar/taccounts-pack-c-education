import { isUploadFiler } from './roles.mjs';

export function createUploadCommands(deps) {
  const {
    runAcc,
    sendWhatsAppMedia,
    waitForUploadIntake,
    currentGroupId,
    money,
    formatUploadBatchCard,
    log,
    errorMessage,
    DEFAULT_ACCOUNT_ID,
  } = deps;

function parseUploadCommand(body, verb) {
  const text = String(body ?? '')
    .replace(new RegExp(`^\\s*\\/?${verb}\\b`, 'i'), '')
    .trim();
  const tokens = text.split(/\s+/).filter(Boolean);
  if (verb === 'file' && tokens[0]?.toLowerCase() === 'list') {
    return { action: 'list', batchId: null, targets: 'all', type: null };
  }
  let batchId = null;
  const batchIndex = tokens.findIndex(
    (token) => token.toLowerCase() === 'batch',
  );
  if (batchIndex >= 0) {
    batchId = tokens[batchIndex + 1] ?? null;
    tokens.splice(batchIndex, 2);
  }
  let type = null;
  if (verb === 'file') {
    const aliases = {
      receipts: 'receipt',
      receipt: 'receipt',
      invoices: 'invoice',
      invoice: 'invoice',
      quotations: 'quotation',
      quotation: 'quotation',
      bills: 'bill',
      bill: 'bill',
      statements: 'statement',
      statement: 'statement',
      other: 'other',
    };
    // Client uploads are inbound filing by default. Use an explicit
    // `receipt` only when the document should be posted as a payment.
    type = 'other';
    const last = tokens[tokens.length - 1]?.toLowerCase();
    if (last && aliases[last]) {
      type = aliases[last];
      tokens.pop();
    }
  }
  if (verb === 'skip' && tokens.length === 0) {
    return { action: 'list', batchId, targets: 'all', type: null };
  }
  const targets = tokens.join(',').trim() || 'all';
  return { action: verb, batchId, targets, type };
}

function uploadBatchHasActionableItems(card) {
  return (card.items ?? []).some((item) =>
    ['needs_review', 'ready_to_confirm'].includes(item.status),
  );
}

function uploadBatchEmptyMessage(card) {
  const items = card.items ?? [];
  const duplicates = items.filter(
    (item) => item.status === 'duplicate',
  ).length;
  return [
    `ℹ️ 呢個 batch 冇可處理嘅項目${
      duplicates ? `（${duplicates} 個係重複檔案）` : ''
    }。`,
    '重複上傳唔會再 filing；請用新檔案再上傳（會加入同一個 batch）。',
  ].join('\n');
}

async function handleUploadFileCommand(
  body,
  ctx,
  event,
  privileged,
) {
  const groupId = currentGroupId(ctx, event);
  const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;
  if (!groupId) {
    return { text: '呢個指令只可以在群組內使用。' };
  }
  const parsed = parseUploadCommand(body, 'file');
  if (parsed.error) return { text: parsed.error };
  const binding = await runAcc([
    'group',
    'resolve',
    '--group-jid',
    groupId,
    '--account',
    accountId,
    '--sender',
    ctx?.senderId ?? event?.senderId ?? '',
    '--json',
  ]);
  if (!binding.found) {
    return { text: '此群組未綁定公司。' };
  }
  const isGroupAdmin = isUploadFiler({
    privileged,
    groupRole: binding.role,
  });
  if (!isGroupAdmin) {
    return { text: '⛔ 只有 會計 / ITE 可以上載。' };
  }
  const company = binding.company.code;
  if (parsed.action === 'list') {
    const card = await runAcc([
      'upload',
      'list',
      '--company',
      company,
      '--group-jid',
      groupId,
      '--json',
    ]);
    if (!card.found) {
      return { text: '未有任何待處理上傳。' };
    }
    return { text: formatUploadBatchCard(card) };
  }

  if (!(await waitForUploadIntake())) {
    return {
      text: '⏳ 上傳仍在處理中，請稍後再輸入 /上載。',
    };
  }

  let batchId = parsed.batchId;
  if (!batchId) {
    const listed = await runAcc([
      'upload',
      'list',
      '--company',
      company,
      '--group-jid',
      groupId,
      '--json',
    ]);
    if (!listed.found) {
      return { text: '未有任何 open upload batch。' };
    }
    if (
      parsed.targets === 'all' &&
      !uploadBatchHasActionableItems(listed)
    ) {
      return { text: uploadBatchEmptyMessage(listed) };
    }
    batchId = listed.batch.id;
  }
  let result;
  try {
    result = await runAcc([
      'upload',
      'file',
      '--company',
      company,
      '--batch-id',
      batchId,
      '--items',
      parsed.targets,
      '--type',
      parsed.type,
      '--actor',
      ctx?.senderId ?? event?.senderId ?? 'admin',
      '--json',
    ]);
  } catch (error) {
    if (/No matching upload items/i.test(errorMessage(error))) {
      return { text: uploadBatchEmptyMessage({ items: [] }) };
    }
    throw error;
  }
  const lines = [
    `✅ 已準備 filing（未上 Dropbox）`,
    `- 已準備：${result.prepared.length}`,
  ];
  if (result.skipped?.length) {
    lines.push(`- 跳過：${result.skipped.length}（duplicate/filed）`);
  }
  let hasExpiry = false;
  for (const item of result.prepared ?? []) {
    try {
      const extraction = JSON.parse(item.extraction_json || '{}');
      if (extraction.expiry_date) {
        hasExpiry = true;
        lines.push(
          `🪪 #${item.sequence_no} 到期 ${extraction.expiry_date}${
            extraction.br_number
              ? `（BR ${extraction.br_number}）`
              : ''
          }`,
        );
      }
    } catch {
      // Ignore malformed extraction JSON.
    }
  }
  if (hasExpiry) {
    lines.push('請核對到期日；唔對用 /改 <項目> 到期日=YYYY-MM-DD');
  }
  lines.push('', '/入數');
  return { text: lines.join('\n') };
}

async function handleUploadConfirmCommand(
  body,
  ctx,
  event,
  privileged,
) {
  const groupId = currentGroupId(ctx, event);
  const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;
  if (!groupId) {
    return { text: '呢個指令只可以在群組內使用。' };
  }
  const parsed = parseUploadCommand(body, 'confirm');
  if (parsed.error) return { text: parsed.error };
  const binding = await runAcc([
    'group',
    'resolve',
    '--group-jid',
    groupId,
    '--account',
    accountId,
    '--sender',
    ctx?.senderId ?? event?.senderId ?? '',
    '--json',
  ]);
  if (!binding.found) {
    return { text: '此群組未綁定公司。' };
  }
  if (!isUploadFiler({ privileged, groupRole: binding.role })) {
    return { text: '⛔ 只有 會計 / ITE 可以入數。' };
  }
  const company = binding.company.code;
  let batchId = parsed.batchId;
  if (!batchId) {
    const listed = await runAcc([
      'upload',
      'list',
      '--company',
      company,
      '--group-jid',
      groupId,
      '--json',
    ]);
    if (!listed.found) {
      return { text: '未有任何 open upload batch。' };
    }
    if (
      parsed.targets === 'all' &&
      !uploadBatchHasActionableItems(listed)
    ) {
      return { text: uploadBatchEmptyMessage(listed) };
    }
    batchId = listed.batch.id;
  }
  let result;
  try {
    result = await runAcc([
      'upload',
      'confirm',
      '--company',
      company,
      '--batch-id',
      batchId,
      '--items',
      parsed.targets,
      '--actor',
      ctx?.senderId ?? event?.senderId ?? 'admin',
      '--json',
    ]);
  } catch (error) {
    if (/No matching upload items/i.test(errorMessage(error))) {
      return { text: uploadBatchEmptyMessage({ items: [] }) };
    }
    throw error;
  }
  const lines = [
    `✅ Confirmed ${result.confirmed.length} 張`,
  ];
  for (const item of result.confirmed) {
    lines.push(
      `#${item.sequenceNo} ${item.fileType}${
        item.paymentNumber ? ` — ${item.paymentNumber}` : ''
      }`,
    );
    if (item.renewal) {
      lines.push(
        `🪪 #${item.sequenceNo} ${
          item.renewal.documentType === 'br' ? 'BR' : '文件'
        } 到期 ${item.renewal.expiryDate}，已設續期提醒`,
      );
    }
    if (item.receiptPdfError) {
      lines.push(
        `⚠️ #${item.sequenceNo} 收據 PDF 問題：${item.receiptPdfError}`,
      );
    } else if (item.receiptPdfPath && !item.receiptDropboxPath) {
      lines.push(`⚠️ #${item.sequenceNo} 收據 PDF 未上 Dropbox`);
    }
    if (item.receiptPdfPath) {
      try {
        await sendWhatsAppMedia({
          target: groupId,
          mediaPath: item.receiptPdfPath,
          caption: `🏢 ${binding?.company?.code ?? ''}｜收據 ${item.paymentNumber ?? ''}`.trim(),
          accountId,
        });
      } catch (error) {
        log(
          `upload receipt pdf send failed #${item.sequenceNo}: ${errorMessage(
            error,
          )}`,
        );
      }
    }
  }
  if (result.skipped?.length) {
    lines.push(`跳過：${result.skipped.length}`);
  }
  if (result.failures?.length) {
    lines.push('', `❌ 未能 confirm ${result.failures.length} 張`);
    for (const failure of result.failures) {
      lines.push(`#${failure.sequenceNo} [${failure.code}] ${failure.message}`);
      if (failure.code === 'no_invoice') {
        lines.push(
          `👉 /配單 ${failure.sequenceNo} <發票號> 或 /改 ${failure.sequenceNo} ...`,
        );
      } else if (failure.code === 'not_ready') {
        lines.push(`👉 請先 /上載 ${failure.sequenceNo}`);
      } else if (failure.code === 'multi_document') {
        lines.push(
          `👉 呢個 PDF 含多份文件，請分割 PDF 或用 /改 ${failure.sequenceNo} 檢查`,
        );
      } else if (failure.code === 'amount') {
        lines.push(`👉 /改 ${failure.sequenceNo} <金額> <日期> ...`);
      }
    }
    lines.push('', '修正後請重新 /上載，再 /入數。');
  }
  return { text: lines.join('\n') };
}

async function handleUploadSkipCommand(
  body,
  ctx,
  event,
  privileged,
) {
  const groupId = currentGroupId(ctx, event);
  const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;
  if (!groupId) {
    return { text: '呢個指令只可以在群組內使用。' };
  }
  const parsed = parseUploadCommand(body, 'skip');
  const binding = await runAcc([
    'group',
    'resolve',
    '--group-jid',
    groupId,
    '--account',
    accountId,
    '--sender',
    ctx?.senderId ?? event?.senderId ?? '',
    '--json',
  ]);
  if (!binding.found) {
    return { text: '此群組未綁定公司。' };
  }
  if (!isUploadFiler({ privileged, groupRole: binding.role })) {
    return { text: '⛔ 只有 會計 / ITE 可以唔要。' };
  }
  const company = binding.company.code;
  if (parsed.action === 'list') {
    const card = await runAcc([
      'upload',
      'list',
      '--company',
      company,
      '--group-jid',
      groupId,
      '--json',
    ]);
    if (!card.found) {
      return { text: '未有任何待處理上傳。' };
    }
    const lines = [
      '🗑️ 請輸入 /唔要 <項目編號>',
      ...card.items.map((item) => {
        const extraction = item.extraction ?? {};
        const amount =
          typeof extraction.amount_cents === 'number'
            ? money(extraction.amount_cents)
            : '-';
        return `#${item.sequence_no} ${item.status} ${amount} ${extraction.bank_reference ?? '-'}`;
      }),
      '',
      '例如：/唔要 2',
    ];
    return { text: lines.join('\n') };
  }
  let batchId = parsed.batchId;
  if (!batchId) {
    const listed = await runAcc([
      'upload',
      'list',
      '--company',
      company,
      '--group-jid',
      groupId,
      '--json',
    ]);
    if (!listed.found) {
      return { text: '未有任何待處理上傳。' };
    }
    batchId = listed.batch.id;
  }
  const result = await runAcc([
    'upload',
    'skip',
    '--company',
    company,
    '--batch-id',
    batchId,
    '--items',
    parsed.targets,
    '--actor',
    ctx?.senderId ?? event?.senderId ?? 'admin',
    '--json',
  ]);
  return {
    text: `🗑️ 已 skip ${result.skipped.length} 張`,
  };
}

const UPLOAD_EDIT_FIELDS = new Map([
  ['amount', 'amount'],
  ['金額', 'amount'],
  ['date', 'date'],
  ['日期', 'date'],
  ['ref', 'ref'],
  ['reference', 'ref'],
  ['參考', 'ref'],
  ['payer', 'payer'],
  ['付款人', 'payer'],
  ['payee', 'payee'],
  ['收款人', 'payee'],
  ['invoice', 'invoice'],
  ['發票', 'invoice'],
  ['quote', 'quote'],
  ['報價', 'quote'],
  ['expiry', 'expiry'],
  ['expiry_date', 'expiry'],
  ['到期日', 'expiry'],
  ['doc-type', 'docType'],
  ['doctype', 'docType'],
  ['type', 'docType'],
  ['文件類型', 'docType'],
]);

function parseUploadEditFields(tokens) {
  const fields = {};
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const separator = token.match(/^([^=:：]+)[=:：](.*)$/);
    let key;
    let value;
    if (separator) {
      key = separator[1].trim().toLowerCase();
      value = separator[2].trim();
    } else {
      key = token.trim().toLowerCase();
      value = tokens[index + 1]?.trim();
      if (value === undefined) {
        return { error: `缺少 ${token} 嘅值。` };
      }
      index += 1;
    }
    const field = UPLOAD_EDIT_FIELDS.get(key);
    if (!field) {
      return { error: `唔識欄位：${key}` };
    }
    fields[field] = value;
  }
  return { fields };
}

function uploadItemSummary(item) {
  const extraction = item.extraction ?? {};
  const amount =
    typeof extraction.amount_cents === 'number'
      ? money(extraction.amount_cents)
      : '-';
  const pageMarker =
    typeof extraction.page_count === 'number' &&
    extraction.page_count > 1
      ? ` 📄 ${extraction.page_count}頁`
      : '';
  const multiMarker = extraction.multi_document
    ? ' ⚠️ 多份文件'
    : '';
  const expiryMarker = extraction.expiry_date
    ? ` 🪪 到期 ${extraction.expiry_date}`
    : '';
  return `#${item.sequence_no} ${item.status} ${amount} ${
    extraction.payment_date ?? '-'
  } ${extraction.bank_reference ?? '-'}${pageMarker}${multiMarker}${expiryMarker}`;
}

async function latestUploadBatch(company, groupId) {
  const card = await runAcc([
    'upload',
    'list',
    '--company',
    company,
    '--group-jid',
    groupId,
    '--json',
  ]);
  if (!card.found || !card.batch) return null;
  return card;
}

async function handleUploadEditCommand(
  body,
  ctx,
  event,
  privileged,
) {
  const groupId = currentGroupId(ctx, event);
  const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;
  if (!groupId) {
    return { text: '呢個指令只可以在群組內使用。' };
  }
  const binding = await runAcc([
    'group',
    'resolve',
    '--group-jid',
    groupId,
    '--account',
    accountId,
    '--sender',
    ctx?.senderId ?? event?.senderId ?? '',
    '--json',
  ]);
  if (!binding.found) {
    return { text: '此群組未綁定公司。' };
  }
  if (!isUploadFiler({ privileged, groupRole: binding.role })) {
    return { text: '⛔ 只有 會計 / ITE 可以修改掃描結果。' };
  }
  const company = binding.company.code;
  const card = await latestUploadBatch(company, groupId);
  if (!card) {
    return { text: '未有任何待處理上傳。' };
  }
  const text = String(body ?? '')
    .replace(/^\s*\/?(?:edit|fix)\b/i, '')
    .trim();
  const tokens = text.split(/\s+/).filter(Boolean);
  if (!tokens.length) {
    return {
      text: [
        '✏️ 請輸入 /改 <金額> <日期> <參考> <付款人> <收款人>',
        '例：/改 30 2026-07-17 123456 B_Customer CLIENT01',
        '多個項目時：/改 7 ...',
        '',
        ...card.items.map(uploadItemSummary),
      ].join('\n'),
    };
  }
  const editable = card.items.filter((item) =>
    ['needs_review', 'ready_to_confirm'].includes(item.status),
  );
  let sequenceNo = null;
  const first = tokens[0]?.replace(/^#/, '');
  if (/^\d+$/.test(first ?? '')) {
    const candidate = Number(first);
    if (
      card.items.some(
        (item) => item.sequence_no === candidate,
      )
    ) {
      sequenceNo = candidate;
      tokens.shift();
    }
  }
  if (sequenceNo === null) {
    if (editable.length === 1) {
      sequenceNo = editable[0].sequence_no;
    } else if (editable.length === 0) {
      return { text: '冇可修改嘅項目。' };
    } else {
      return {
        text: [
          '請指定項目：/改 <項目> <金額> <日期> <參考> <付款人> <收款人>',
          '',
          ...editable.map(uploadItemSummary),
        ].join('\n'),
      };
    }
  }
  let fields;
  if (tokens.some((token) => /[=:：]/.test(token))) {
    const parsed = parseUploadEditFields(tokens);
    if (parsed.error) return { text: parsed.error };
    fields = parsed.fields;
  } else {
    if (tokens.length > 5) {
      return {
        text: '用法：/改 <金額> <日期> <參考> <付款人> <收款人>',
      };
    }
    const [amount, date, ref, payer, payee] = tokens;
    fields = {};
    if (amount && amount !== '-') fields.amount = amount;
    if (date && date !== '-') fields.date = date;
    if (ref && ref !== '-') fields.ref = ref;
    if (payer && payer !== '-') fields.payer = payer;
    if (payee && payee !== '-') fields.payee = payee;
  }
  if (!Object.keys(fields).length) {
    return {
      text: '請提供最少一個欄位，例如 /改 7 金額=30 日期=2026-07-17',
    };
  }
  const args = [
    'upload',
    'edit',
    '--company',
    company,
    '--batch-id',
    card.batch.id,
    '--items',
    String(sequenceNo),
    '--actor',
    ctx?.senderId ?? event?.senderId ?? 'admin',
  ];
  const optionMap = {
    amount: '--amount',
    date: '--date',
    ref: '--ref',
    payer: '--payer',
    payee: '--payee',
    invoice: '--invoice',
    quote: '--quote',
    expiry: '--expiry',
    docType: '--doc-type',
  };
  for (const [field, value] of Object.entries(fields)) {
    args.push(optionMap[field], value);
  }
  args.push('--json');
  const item = await runAcc(args);
  const extraction = JSON.parse(item.extraction_json || '{}');
  return {
    text: [
      `✅ 已更新 #${sequenceNo}`,
      `金額：${money(extraction.amount_cents ?? 0)}`,
      `日期：${extraction.payment_date ?? '-'}`,
      `參考：${extraction.bank_reference ?? '-'}`,
      ...(extraction.expiry_date
        ? [`到期日：${extraction.expiry_date}`]
        : []),
      '',
      '請重新 /上載，然後 /入數。',
    ].join('\n'),
  };
}

async function handleUploadMatchCommand(
  body,
  ctx,
  event,
  privileged,
) {
  const groupId = currentGroupId(ctx, event);
  const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;
  if (!groupId) {
    return { text: '呢個指令只可以在群組內使用。' };
  }
  const binding = await runAcc([
    'group',
    'resolve',
    '--group-jid',
    groupId,
    '--account',
    accountId,
    '--sender',
    ctx?.senderId ?? event?.senderId ?? '',
    '--json',
  ]);
  if (!binding.found) {
    return { text: '此群組未綁定公司。' };
  }
  if (!isUploadFiler({ privileged, groupRole: binding.role })) {
    return { text: '⛔ 只有 會計 / ITE 可以配對發票。' };
  }
  const company = binding.company.code;
  const card = await latestUploadBatch(company, groupId);
  if (!card) {
    return { text: '未有任何待處理上傳。' };
  }
  const text = String(body ?? '')
    .replace(/^\s*\/?match\b/i, '')
    .trim();
  const tokens = text.split(/\s+/).filter(Boolean);
  if (!tokens.length) {
    return {
      text: [
        '🔗 請輸入 /配單 <項目> <發票號 | 報價號>',
        '例：/配單 7 INV-20261126-001-01',
        '',
        ...card.items.map(uploadItemSummary),
      ].join('\n'),
    };
  }
  const sequenceNo = Number(tokens.shift());
  if (!Number.isInteger(sequenceNo) || sequenceNo <= 0) {
    return { text: '用法：/配單 7 INV-... 或 /配單 7 202611...' };
  }
  const target = tokens.join(' ').trim();
  if (!target) {
    return { text: '請提供 invoice number 或 quote number。' };
  }
  const matchedItem = (card.items ?? []).find(
    (candidate) => Number(candidate.sequence_no) === sequenceNo,
  );
  if (!matchedItem) {
    return { text: `搵唔到 #${sequenceNo}，請先 /上載 清單。` };
  }
  if (String(matchedItem.file_type ?? '') !== 'receipt') {
    return {
      text: '⛔ /配單 只限收據；其他類型只歸檔，請直接 /上載 → /入數。',
    };
  }
  const isInvoice =
    /^(?:invoice|inv)[=:：]/i.test(target) ||
    /^INV-\d{8}-\d{3}-\d{2}$/i.test(target) ||
    /^INV-\d{8}-\d{2}$/i.test(target);
  const value = target.replace(/^(?:invoice|inv|quote)[=:：]/i, '');
  const args = [
    'upload',
    'match',
    '--company',
    company,
    '--batch-id',
    card.batch.id,
    '--items',
    String(sequenceNo),
    '--actor',
    ctx?.senderId ?? event?.senderId ?? 'admin',
    isInvoice ? '--invoice' : '--quote',
    value,
    '--json',
  ];
  const item = await runAcc(args);
  const extraction = JSON.parse(item.extraction_json || '{}');
  return {
    text: [
      `✅ 已配對 #${sequenceNo}`,
      `發票：${extraction.invoice_number ?? '-'}`,
      `報價：${extraction.quote_number ?? '-'}`,
      '',
      '請重新 /上載，然後 /入數。',
    ].join('\n'),
  };
}



  return {
    handleUploadFileCommand,
    handleUploadConfirmCommand,
    handleUploadSkipCommand,
    handleUploadEditCommand,
    handleUploadMatchCommand,
  };
}
