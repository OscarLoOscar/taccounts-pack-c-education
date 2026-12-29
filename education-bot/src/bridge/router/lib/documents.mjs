function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function isValidISODate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
  );
}

export function normalizeDateInput(value) {
  const text = String(value ?? '').trim();
  if (isValidISODate(text)) return text;

  const dmy = text.match(
    /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/,
  );
  if (dmy) {
    const iso = `${dmy[3]}-${String(Number(dmy[2])).padStart(2, '0')}-${String(Number(dmy[1])).padStart(2, '0')}`;
    return isValidISODate(iso) ? iso : '';
  }
  return '';
}

export function quoteUsage() {
  return `📄 單據 PDF 用法

報價（數量@單價）：
/報價 <客戶名或3位客戶號> <服務> <數量>@<單價> [每行一個項目]
例：/報價 001 service 1@1000（001 = /公司 清單 嘅客戶號）
（有客戶名會記住做 default；之後可以唔打客戶）
（名有空格用 "..."，例如 "ABC Ltd"）
（冇 @ 嘅行 = 上一個 item 嘅 Description）

舊式一行（仍然接受）：
/報價 <客戶> <服務> <單價> <數量> [重複...]

報價（多行）：
/報價
客戶: ABC Ltd
日期: 2026-11-24
項目: Consulting service | 1 | 10000

取回報價：/報價 202611240101
發票：/發票 INV-20261124-01
收據：/收據 RCT-20261125-002-01`;
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

const COMMAND_WORDS =
  '(?:\\/?(?:quotations|quotes|quotation|quote|invoice|receipt|help|myid|addgroup|allow|admin|list|remind|company|report|pdf)\\b|(?:取消全部授權|取消群組授權|移除群組授權|移除授權|授權群組|會計公司|自動出單|客戶供應商|供應商單|會計科目|會計公司清單|取消管理員|設管理員|降為客戶|我的資料|報價單|報價|發票|收據|上載|入數|配單|唔要|掃描|續期|提醒|公司|群組|會計|接受|目錄|已歸檔|攞檔|搵|傳送|打包|報表|月結|年結|分錄|期初|退款單|收支|紀錄|用戶|雲端|狀態|監察|說明|授權|封鎖|解封|名單|管理員|改))';

export function groupIdFromSessionKey(sessionKey) {
  const match = String(sessionKey ?? '').match(
    /(?:^|:)group:([^:]+@g\.us)(?::|$)/i,
  );
  return match ? match[1] : '';
}

export function stripLeadingMentions(body) {
  const text = String(body ?? '').replace(
    /^[‎‏‪-‮⁦-⁩\s]+/,
    '',
  );
  const match = text.match(
    new RegExp(`^(@[^\\n]*?)\\s+(${COMMAND_WORDS}[\\s\\S]*)$`, 'i'),
  );
  if (match) return match[2].trim();
  return text.trim();
}

function tokenizeArgs(input) {
  const text = String(input ?? '')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'");
  const tokens = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match;
  while ((match = re.exec(text))) {
    tokens.push(match[1] ?? match[2] ?? match[3]);
  }
  return tokens;
}

function parseQuoteShorthand(text) {
  const tokens = tokenizeArgs(text);
  if (tokens.length < 3) {
    return { error: quoteUsage() };
  }
  const customer = tokens[0];
  const rest = tokens.slice(1);

  if (rest.length === 2) {
    const priceRaw = rest[0];
    const qtyRaw = rest[1];
    const price = Number(String(priceRaw).replace(/,/g, ''));
    const qty = Number(String(qtyRaw).replace(/,/g, ''));
    if (!Number.isFinite(price) || price < 0) {
      return { error: `單價無效：${priceRaw}` };
    }
    if (!Number.isFinite(qty) || qty <= 0) {
      return { error: `數量無效：${qtyRaw}` };
    }
    return {
      customer,
      date: todayISO(),
      items: [`service|${qty}|${price}`],
    };
  }

  if (rest.length % 3 !== 0) {
    return {
      error: `報價格式：報價 <客戶> <服務> <數量>@<單價> [每行一個項目]\n舊式：報價 <客戶> <服務> <單價> <數量> [重複...]\n\n${quoteUsage()}`,
    };
  }

  const items = [];
  for (let index = 0; index < rest.length; index += 3) {
    const service = rest[index];
    const priceRaw = rest[index + 1];
    const qtyRaw = rest[index + 2];
    if (!service) {
      return { error: '服務名稱唔可以空白。' };
    }
    if (service.includes('|')) {
      return { error: '服務名稱唔可以有 |。' };
    }
    const price = Number(String(priceRaw).replace(/,/g, ''));
    const qty = Number(String(qtyRaw).replace(/,/g, ''));
    if (!Number.isFinite(price) || price < 0) {
      return { error: `單價無效：${priceRaw}` };
    }
    if (!Number.isFinite(qty) || qty <= 0) {
      return { error: `數量無效：${qtyRaw}` };
    }
    items.push(`${service}|${qty}|${price}`);
  }

  return {
    customer,
    date: todayISO(),
    items,
  };
}

export function parseDocumentReference(verb, body) {
  const command = String(verb ?? '').toLowerCase();
  if (command !== 'invoice' && command !== 'receipt') {
    return '';
  }
  const prefix =
    command === 'invoice' ? '(?:invoice|發票)' : '(?:receipt|收據)';
  const text = String(body ?? '')
    .replace(
      new RegExp(`^\\s*\\/?(?:${prefix})\\s*`, 'i'),
      '',
    )
    .trim();
  if (!text || /\s/.test(text)) return '';
  return text.toUpperCase();
}

export function parseDocumentCommandNumber(verb, body) {
  const command = String(verb ?? '').toLowerCase();
  if (command !== 'invoice' && command !== 'receipt') {
    return '';
  }
  const text = String(body ?? '')
    .replace(new RegExp(`^\\s*\\/?${command}\\b`, 'i'), '')
    .trim()
    .toUpperCase();
  if (command === 'invoice') {
    return /^(?:INV-\d{8}-\d{2}|INV-\d{8}-\d{3}-\d{2})$/.test(
      text,
    )
      ? text
      : '';
  }
  return /^RCT-\d{8}(?:-\d{3})?-\d{2}$/.test(text) ? text : '';
}

function normalizeItemSpec(value) {
  const parts = String(value ?? '')
    .split('|')
    .map((part) => part.trim());
  if (parts.length < 3) {
    throw new Error(
      '項目格式要係：描述 | 數量 | 單價（可以加 | 科目）',
    );
  }
  const [description, qtyRaw, priceRaw, accountCode = ''] = parts;
  if (!description) {
    throw new Error('項目描述唔可以空白。');
  }
  const qty = Number(qtyRaw);
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error(`項目數量無效：${qtyRaw}`);
  }
  const price = Number(String(priceRaw).replace(/,/g, ''));
  if (!Number.isFinite(price) || price < 0) {
    throw new Error(`項目單價無效：${priceRaw}`);
  }
  const normalized = [description, String(qty), String(price)];
  if (accountCode) normalized.push(accountCode);
  return normalized.join('|');
}

export function parseQuoteMessage(body) {
  const text = String(body ?? '')
    .replace(
      /^\s*\/?(?:quotations|quotes|quotation|quote|報價單|報價)\s*/i,
      '',
    )
    .trim();
  if (!text) {
    return { error: quoteUsage() };
  }

  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (
    lines.length === 1 &&
    /^(?:\d{12}|\d{15})$/.test(lines[0])
  ) {
    return { quoteNumber: lines[0] };
  }

  if (!/[:：]/.test(text)) {
    return parseQuoteShorthand(text);
  }

  let customer = '';
  let date = '';
  let validUntil = '';
  let discount = '';
  const items = [];
  const notes = [];

  for (const line of lines) {
    const match = line.match(/^([^:：]+)[:：]\s*(.+)$/);
    if (!match) {
      return {
        error: `唔識呢行：${line}\n\n${quoteUsage()}`,
      };
    }
    const key = match[1].trim().toLowerCase();
    const value = match[2].trim();

    if (['customer', 'client', '客戶', '客户'].includes(key)) {
      customer = value;
      continue;
    }
    if (['date', '日期'].includes(key)) {
      date = value;
      continue;
    }
    if (['item', 'items', '項目', '项目'].includes(key)) {
      items.push(value);
      continue;
    }
    if (
      ['valid', 'valid until', 'validuntil', '有效期'].includes(key)
    ) {
      validUntil = value;
      continue;
    }
    if (['notes', 'note', '備註', '备注'].includes(key)) {
      notes.push(value);
      continue;
    }
    if (['discount', '折扣'].includes(key)) {
      discount = value;
      continue;
    }
    return {
      error: `唔識呢個欄位：${match[1].trim()}\n\n${quoteUsage()}`,
    };
  }

  if (!customer) {
    return { error: `缺少「客戶 / Customer」。\n\n${quoteUsage()}` };
  }
  if (!date) {
    return { error: `缺少「日期 / Date」。\n\n${quoteUsage()}` };
  }
  if (!items.length) {
    return { error: `最少要有一個「項目 / Item」。\n\n${quoteUsage()}` };
  }

  const normalizedDate = normalizeDateInput(date);
  if (!normalizedDate) {
    return {
      error: `日期格式唔啱：${date}。用 YYYY-MM-DD 或 DD/MM/YYYY。`,
    };
  }

  let normalizedValidUntil = '';
  if (validUntil) {
    normalizedValidUntil = normalizeDateInput(validUntil);
    if (!normalizedValidUntil) {
      return {
        error: `有效期格式唔啱：${validUntil}。用 YYYY-MM-DD 或 DD/MM/YYYY。`,
      };
    }
  }

  if (discount) {
    const parsedDiscount = Number(
      String(discount).replace(/,/g, ''),
    );
    if (!Number.isFinite(parsedDiscount) || parsedDiscount < 0) {
      return { error: `折扣無效：${discount}` };
    }
  }

  let normalizedItems;
  try {
    normalizedItems = items.map(normalizeItemSpec);
  } catch (error) {
    return { error: errorMessage(error) };
  }

  return {
    customer,
    date: normalizedDate,
    items: normalizedItems,
    validUntil: normalizedValidUntil || undefined,
    notes: notes.length ? notes.join('\n') : undefined,
    discount: discount || undefined,
  };
}

/**
 * Parse a group-scoped quote. The group binding supplies the default customer;
 * items use qty@price and may include an explicit customer to override it.
 * A bare 12/15-digit quote number remains a lookup.
 */
export function groupQuoteUsage() {
  return `📄 群組報價格式

/報價 <服務> <數量>@<單價> [每行一個項目]
例子：
/報價 serverA 1@1000
/報價 qwe service 1@1000  ← 可選客戶，會記住做預設

冇 @ 嘅行 = 上一個項目嘅說明。
客戶由群組預設自動帶入；冇預設就自己打。`;
}

export function parseGroupQuoteMessage(body, customerName) {
  const customer = String(customerName ?? '').trim();
  if (!customer) return parseQuoteMessage(body);
  const sourceText = String(body ?? '')
    .replace(
      /^\s*\/?(?:quotations|quotes|quotation|quote|報價單|報價)\s*/i,
      '',
    )
    .trim();
  if (/^(?:\d{12}|\d{15})$/.test(sourceText)) {
    return parseQuoteMessage(body);
  }
  const quotedCustomer = `"${customer.replace(/"/g, '')}"`;
  const parseBody = /[:：]/.test(sourceText)
    ? `/quote\n客戶: ${customer}\n${sourceText}`
    : `/quote ${quotedCustomer} ${sourceText}`;
  const request = parseQuoteMessage(parseBody);
  if (request.error) {
    return { error: `${groupQuoteUsage()}\n\n${request.error}` };
  }
  request.customer = customer;
  return request;
}

export function parsePdfPath(stdout, kind) {
  const labels = {
    quote: 'Quote PDF',
    invoice: 'Invoice PDF',
    receipt: 'Receipt PDF',
  };
  const label =
    labels[String(kind ?? '').toLowerCase()] ?? String(kind ?? '');
  if (!label) return '';
  const match = String(stdout ?? '').match(
    new RegExp(`${label}:\\s*(.+)`),
  );
  return match ? match[1].trim() : '';
}

export function parseQuoteNumber(stdout) {
  const match = String(stdout ?? '').match(
    /Quote\s+(\d{15}|\d{12})\b/i,
  );
  return match ? match[1] : '';
}

function parseAtItemLine(line) {
  const match = String(line ?? '').match(
    /^(.*?)\s+([0-9][0-9,]*(?:\.[0-9]+)?)\s*@\s*([0-9][0-9,]*(?:\.[0-9]+)?)$/,
  );
  if (!match) return null;
  const service = match[1].trim();
  const qty = Number(match[2].replace(/,/g, ''));
  const price = Number(match[3].replace(/,/g, ''));
  if (!service) return null;
  if (!Number.isFinite(qty) || qty <= 0) return null;
  if (!Number.isFinite(price) || price < 0) return null;
  return { service, qty, price };
}

/**
 * `qty@price` item format:
 *   quote Acompany serverA 1@1000
 *   serverC 2@123
 *   G
 *   H
 *   RR
 * Lines containing `@` are items; every other line is document content
 * (notes). In a bound group the customer is supplied by the group.
 */
export function parseAtItemMessage(body, { groupCustomer = '' } = {}) {
  const text = String(body ?? '')
    .replace(
      /^\s*\/?(?:quotations|quotes|quotation|quote|報價單|報價|invoice|發票|receipt|收據)\b\s*/i,
      '',
    )
    .replace(/<br\s*\/?>/gi, '\n')
    .trim();
  if (!text || !text.includes('@')) return null;
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const items = [];
  let customer = String(groupCustomer ?? '').trim();
  let customerExplicit = false;
  let customerLine = false;
  let firstItem = true;
  for (const line of lines) {
    if (!line.includes('@')) {
      if (!items.length) {
        if (!customerLine) {
          // New format: `quote <customer>` on its own first line, followed
          // by qty@price items and their detail lines.
          customer = line.replace(/\|/g, '/').trim();
          customerExplicit = true;
          customerLine = true;
          continue;
        }
        return {
          error: '客名之後要係 item：<服務> <數量>@<單價>',
        };
      }
      const last = items[items.length - 1];
      last.description = `${last.description}\n${line.replace(
        /\|/g,
        '/',
      )}`;
      continue;
    }
    const parsed = parseAtItemLine(line);
    if (!parsed) {
      return {
        error: `格式唔啱：${line}\n應該係：<服務> <數量>@<單價>`,
      };
    }
    let service = parsed.service;
    if (firstItem) {
      if (!customerLine) {
        const tokens = tokenizeArgs(service);
        if (tokens.length >= 2) {
          // Legacy format: first token is an explicit customer/company name.
          customer = tokens[0];
          service = tokens.slice(1).join(' ').trim();
          customerExplicit = true;
        } else if (tokens.length === 1) {
          service = tokens[0];
        }
      }
      if (!customer) {
        return {
          error:
            '請提供客戶名，例如：報價 Acompany serverA 1@1000',
        };
      }
      if (!service) {
        return { error: '請提供服務名稱。' };
      }
      firstItem = false;
    }
    items.push({
      description: service.replace(/\|/g, '/'),
      qty: parsed.qty,
      price: parsed.price,
    });
  }
  if (!items.length) return null;
  return {
    customer,
    customerExplicit,
    date: todayISO(),
    items: items.map(
      (item) => `${item.description}|${item.qty}|${item.price}`,
    ),
  };
}

export function isDocumentCommandText(
  verb,
  body,
  groupCustomer = '',
) {
  if (String(body ?? '').includes('@')) {
    const parsed = parseAtItemMessage(body, { groupCustomer });
    return Boolean(parsed && !parsed.error);
  }
  if (
    verb === 'quote' &&
    /^\s*\/?(?:quotations|quotes|quotation|quote|報價單|報價)\s+INV-\d{8}(?:-\d{3})?-\d{2}\s*$/i.test(
      String(body ?? ''),
    )
  ) {
    return true;
  }
  if (verb === 'invoice' || verb === 'receipt') {
    const reference = parseDocumentReference(verb, body);
    return Boolean(
      reference &&
        /\d/.test(reference) &&
        reference.length <= 24,
    );
  }
  if (verb === 'quote') {
    const parsed = groupCustomer
      ? parseGroupQuoteMessage(body, groupCustomer)
      : parseQuoteMessage(body);
    return !parsed.error;
  }
  return false;
}

/**
 * A document command is a request only when its arguments satisfy the
 * /quote, /invoice or /receipt usage. The accept form is handled separately
 * because it is not a quote-body parse.
 */
export function isDocumentCommandRequest(
  verb,
  body,
  groupCustomer = '',
) {
  if (
    verb === 'quote' &&
    /^\s*\/?(?:quotations|quotes|quotation|quote|報價單|報價)\s+accept\s+(?:\d{12}|\d{15})\s*$/i.test(
      String(body ?? ''),
    )
  ) {
    return true;
  }
  return isDocumentCommandText(verb, body, groupCustomer);
}

/**
 * Resolve a typed document reference into the stored number and the company
 * to query. PDF exports are named `<COMPANY>_INV-...`; the prefix is only
 * used to normalise the number, never to switch company. A bound group (or
 * the active DM company) always governs which company's documents are read.
 */
export function documentLookupPlan({ verb, reference, company }) {
  const cleaned = String(reference ?? '').trim().toUpperCase();
  const prefixed = cleaned.match(/^([A-Z0-9]{2,8})_(.+)$/);
  let prefixCompany = '';
  let raw = cleaned;
  if (
    prefixed &&
    /^(?:(?:INV|RCT)-)?\d{8}(?:-\d{3})?-\d{2}$/.test(prefixed[2])
  ) {
    prefixCompany = prefixed[1];
    raw = prefixed[2];
  }
  let number = raw;
  if (/^\d{8}(?:-\d{3})?-\d{2}$/.test(number)) {
    number = `${verb === 'receipt' ? 'RCT' : 'INV'}-${number}`;
  }
  const context = String(company ?? '').trim().toUpperCase();
  return {
    number,
    prefixCompany,
    companies: context ? [context] : [],
  };
}

export function isDocumentPrefixMismatch(plan) {
  return Boolean(
    plan?.prefixCompany &&
      !plan.companies.includes(plan.prefixCompany),
  );
}
