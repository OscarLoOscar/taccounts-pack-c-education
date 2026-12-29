import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { definePluginEntry } from '../router-sdk.mjs';
import {
  addUnique,
  canUseBot,
  ensureAccessFile,
  isAdmin,
  isBlocked,
  loadAccess,
  normalizePhone,
  removeValue,
  saveAccess,
} from './lib/access.mjs';
import {
  handleRemind,
  loadReminders,
  saveReminders,
  startReminderScheduler,
} from './lib/reminders.mjs';
import { createUploadCommands } from './lib/upload-commands.mjs';
import {
  createGoodsReceiptCommands,
  isGoodsReceiptCaption,
} from './lib/goods-receipt-commands.mjs';
import { createRenewalCommands } from './lib/renewal-commands.mjs';
import {
  createEducationCommands,
  isEducationReceiptCaption,
} from './lib/education-commands.mjs';
import { createFileCommands } from './lib/file-commands.mjs';
import { createRecurringCommands } from './lib/recurring-commands.mjs';
import { createReadCommands } from './lib/read-commands.mjs';
import { isClientMember } from './lib/roles.mjs';
import { parseGroupBindInput } from './lib/group-input.mjs';
import { formatLocalPhone } from './lib/phone.mjs';
import { normalizeCommandText } from './lib/command-names.mjs';
import {
  documentLookupPlan,
  groupIdFromSessionKey,
  isDocumentCommandRequest,
  isDocumentCommandText,
  isDocumentPrefixMismatch,
  parseAtItemMessage,
  parseDocumentReference,
  parseGroupQuoteMessage,
  parsePdfPath,
  parseQuoteMessage,
  parseQuoteNumber,
  stripLeadingMentions,
} from './lib/documents.mjs';
import {
  companyContextLine,
  companyLabel as formatCompanyLabel,
  companyReplyPrefix,
  decideCompanySwitch,
  partyNumberReference,
  UNBOUND_GROUP_MESSAGE,
} from '../company-context.ts';

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(
  process.env.LOBSTER_PROJECT_ROOT ?? path.join(HERE, '..', '..', '..'),
);
const ACC = process.env.LOBSTER_ACC ?? path.join(PROJECT_ROOT, 'bin', 'acc');
const WA_CLI = process.env.LOBSTER_WA_CLI ?? path.join(PROJECT_ROOT, 'bin', 'wa');
const BRIDGE_HOME =
  process.env.LOBSTER_BRIDGE_HOME ??
  path.join(os.homedir(), '.claudecode-accounting');
const STATE_DIR =
  process.env.LOBSTER_STATE_DIR ?? path.join(BRIDGE_HOME, 'accounting');
const INBOUND_MEDIA_DIR =
  process.env.LOBSTER_INBOUND_MEDIA_DIR ??
  path.join(BRIDGE_HOME, 'media', 'inbound');
const OUTBOUND_MEDIA_DIR =
  process.env.LOBSTER_OUTBOUND_MEDIA_DIR ??
  path.join(BRIDGE_HOME, 'media', 'outbound');
const DEFAULT_ACCOUNT_ID =
  process.env.LOBSTER_WA_ACCOUNT ?? 'test01';
const WHATSAPP_AUTH_DIR =
  process.env.LOBSTER_WA_AUTH_DIR ??
  path.join(BRIDGE_HOME, 'whatsapp', DEFAULT_ACCOUNT_ID);
const DEFAULT_COMPANY = process.env.LOBSTER_DEFAULT_COMPANY ?? 'TEST01';
const OWNER_SENDER = process.env.LOBSTER_OWNER_PHONE ?? '+15550009009';
const OWNER_PHONE = normalizePhone(OWNER_SENDER);

function findOwnerLid(phone) {
  const directory = WHATSAPP_AUTH_DIR;
  try {
    for (const file of fs.readdirSync(directory)) {
      if (
        !file.startsWith('lid-mapping-') ||
        !file.endsWith('_reverse.json')
      ) {
        continue;
      }
      const value = JSON.parse(
        fs.readFileSync(path.join(directory, file), 'utf8'),
      );
      const mapped =
        typeof value === 'string'
          ? value
          : value?.phoneNumber ?? value?.phone ?? '';
      if (normalizePhone(mapped) === phone) {
        return file
          .replace(/^lid-mapping-/, '')
          .replace(/_reverse\.json$/, '');
      }
    }
  } catch {
    // Credentials may not be present yet.
  }
  return '';
}

const OWNER_LID = findOwnerLid(OWNER_PHONE);
const STATE_FILE = path.join(STATE_DIR, 'last-receipt.json');
const INVOICE_STATE_FILE = path.join(
  STATE_DIR,
  'pending-invoice.json',
);
const RECURRING_FILE = path.join(
  STATE_DIR,
  'recurring.json',
);
const DOCUMENT_CUSTOMER_FILE = path.join(
  STATE_DIR,
  'document-customer-defaults.json',
);

// ── Receipt mode (test vs production) ────────────────────────────────
// standalone: TEST ENV. /receipt only generates a PDF; no payment/journal
//   is posted. This is the current default.
// payment: PRODUCTION. Record + post a payment, then generate the real
//   receipt PDF. The payment-mode flow is not implemented yet.
// Switch with LOBSTER_RECEIPT_MODE in .env.
const RECEIPT_MODE =
  String(
    process.env.LOBSTER_RECEIPT_MODE ?? 'standalone',
  ).toLowerCase() === 'payment'
    ? 'payment'
    : 'standalone';

// TEST ENV: LOBSTER_RECEIPT_OPEN=1 lets any effectiveAllowed role (e.g.
// viewer) generate standalone receipts. Default 0 = accountingAdmin /
// client_user only.
const RECEIPT_OPEN =
  String(process.env.LOBSTER_RECEIPT_OPEN ?? '0') === '1';

function readDocumentCustomerDefaults() {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(DOCUMENT_CUSTOMER_FILE, 'utf8'),
    );
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function documentCustomerDefault(target) {
  const key = String(target ?? '').trim();
  if (!key) return '';
  return String(
    readDocumentCustomerDefaults()[key] ?? '',
  ).trim();
}

function rememberDocumentCustomer(target, customer) {
  const key = String(target ?? '').trim();
  const name = String(customer ?? '').trim();
  if (!key || !name) return;
  const state = readDocumentCustomerDefaults();
  state[key] = name;
  try {
    ensureDir();
    fs.writeFileSync(
      DOCUMENT_CUSTOMER_FILE,
      `${JSON.stringify(state)}\n`,
      { mode: 0o600 },
    );
  } catch (error) {
    log(
      `document customer default write failed: ${errorMessage(
        error,
      )}`,
    );
  }
}
const GROUP_ONBOARDING_PROMPT =
  '請先設定公司名稱，例如：公司名稱：ABC Ltd，設定後才可以繼續出報價單、發票及收據。';
const ACCESS_FILE = path.join(STATE_DIR, 'access.json');
const REMINDERS_FILE = path.join(STATE_DIR, 'reminders.json');
const LOG_FILE = path.join(STATE_DIR, 'receipt-hook.log');
const MAX_STATE_AGE_MS = 15 * 60 * 1000;
const COMPANY_CODE_RE = /^[A-Z0-9]{2,8}$/;
const ADMIN_COMMANDS = new Set([
  'admin',
  'unadmin',
  'allow',
  'closeall',
  'remove',
  'ban',
  'unban',
  'list',
  'addgroup',
  'ungroup',
  'leave',
]);
const RECOGNIZED_COMMANDS = new Set([
  'help',
  'myid',
  'company',
  'acc',
  'remind',
  'tree',
  'sendme',
  'recurring',
  'group',
  'file',
  'confirm',
  'skip',
  'edit',
  'fix',
  'match',
  'tenant',
  'renewal',
  'education',
  'accounts',
  'party',
  'bill',
  'payment',
  'journal',
  'credit-note',
  'opening',
  'report',
  'month',
  'year',
  'audit',
  'bank',
  'user',
  'dropbox',
  'status',
  'monitor',
  'accept',
  'get',
  'find',
  'zip',
]);
const DOC_COMMANDS = new Set(['quote', 'invoice', 'receipt']);
const DOC_VERB_ALIASES = new Map([
  ['quote', 'quote'],
  ['quotes', 'quote'],
  ['quotation', 'quote'],
  ['quotations', 'quote'],
  ['報價', 'quote'],
  ['報價單', 'quote'],
  ['invoice', 'invoice'],
  ['發票', 'invoice'],
  ['receipt', 'receipt'],
  ['收據', 'receipt'],
]);

let queue = Promise.resolve();
let activeCompanyCache = { code: null, at: 0 };
let stopReminders = null;
function ensureDir() {
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(STATE_DIR, 0o700);
  } catch {
    // Best-effort permissions.
  }
}

function log(line) {
  try {
    ensureDir();
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${line}\n`, {
      mode: 0o600,
    });
  } catch {
    // Logging must not break the hook.
  }
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function enqueue(fn) {
  const next = queue.then(fn, fn);
  queue = next.catch(() => {});
  return next;
}

async function runAccText(args) {
  try {
    const { stdout, stderr } = await execFileAsync(ACC, args, {
      timeout: 240_000,
      maxBuffer: 32 * 1024 * 1024,
    });
    if (stderr && stderr.trim()) {
      log(`acc stderr: ${stderr.trim().slice(0, 500)}`);
    }
    return stdout;
  } catch (error) {
    const stderr =
      typeof error?.stderr === 'string' ? error.stderr.trim() : '';
    const message = stderr || errorMessage(error);
    log(`acc error: ${message.slice(0, 500)}`);
    throw new Error(message);
  }
}

async function runAcc(args) {
  const stdout = await runAccText(args);
  return JSON.parse(stdout.trim());
}

function isImageMessage(body) {
  return /\[media attached:|media:\/\/inbound\/|\[Image\]/i.test(body);
}

const inboundMediaByMessageId = new Map();

function resolveInboundMediaPath(raw) {
  if (!raw) return '';
  const value = String(raw);
  const name = value
    .replace(/^media:\/\/inbound\//i, '')
    .replace(/^file:\/\//i, '');
  const candidate = value.startsWith('media://inbound/')
    ? path.join(INBOUND_MEDIA_DIR, decodeURIComponent(name))
    : path.resolve(value);
  return fs.existsSync(candidate) ? candidate : '';
}

function rememberInboundMedia(event) {
  const messageId = event?.messageId;
  if (!messageId) return;
  const facts = [
    ...(Array.isArray(event?.media) ? event.media : []),
    ...(Array.isArray(event?.originalMedia) ? event.originalMedia : []),
  ];
  const image = facts.find(
    (fact) =>
      fact?.kind === 'image' ||
      fact?.kind === 'document' ||
      String(fact?.contentType ?? '').startsWith('image/') ||
      String(fact?.contentType ?? '') === 'application/pdf',
  );
  const raw = image?.path ?? image?.url;
  const resolved = resolveInboundMediaPath(raw);
  if (!resolved) return;
  inboundMediaByMessageId.set(messageId, resolved);
  log(
    `inbound media remembered id=${messageId} path=${resolved}`,
  );
  if (inboundMediaByMessageId.size > 200) {
    const oldest = inboundMediaByMessageId.keys().next().value;
    if (oldest) inboundMediaByMessageId.delete(oldest);
  }
}

function inboundOriginalFilename(event) {
  const facts = [
    ...(Array.isArray(event?.media) ? event.media : []),
    ...(Array.isArray(event?.originalMedia)
      ? event.originalMedia
      : []),
  ];
  const named = facts.find(
    (fact) =>
      typeof fact?.fileName === 'string' &&
      fact.fileName.trim(),
  );
  return named?.fileName?.trim() || '';
}

function inboundImagePathFromEvent(body, event, ctx) {
  const messageId = event?.messageId ?? ctx?.messageId;
  const remembered = messageId
    ? inboundMediaByMessageId.get(messageId)
    : '';
  if (remembered) return remembered;

  const text = [
    String(body ?? ''),
    String(event?.content ?? ''),
    String(event?.body ?? ''),
    String(event?.cleanedBody ?? ''),
  ].join('\n');
  const attached = text.match(/\[media attached:\s*([^\]\n]+)\]/i);
  if (attached?.[1]) {
    const candidate = path.resolve(attached[1].trim());
    if (fs.existsSync(candidate)) return candidate;
  }
  const match = text.match(/media:\/\/inbound\/([^\s)\]>"']+)/i);
  if (match?.[1]) {
    const name = decodeURIComponent(match[1]).replace(/^\/+/, '');
    const candidate = path.join(INBOUND_MEDIA_DIR, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  const candidates = [
    event?.mediaPath,
    ctx?.mediaPath,
    event?.media?.path,
    event?.media?.[0]?.path,
    ctx?.media?.[0]?.path,
    event?.mediaPaths?.[0],
    event?.mediaUrl,
    ctx?.mediaUrl,
    event?.media?.url,
    event?.mediaUrls?.[0],
  ];
  for (const raw of candidates) {
    if (!raw) continue;
    const value = String(raw);
    const name = value
      .replace(/^media:\/\/inbound\//i, '')
      .replace(/^file:\/\//i, '');
    const candidate =
      value.startsWith('media://inbound/')
        ? path.join(INBOUND_MEDIA_DIR, decodeURIComponent(name))
        : path.resolve(value);
    if (fs.existsSync(candidate)) return candidate;
  }
  return '';
}


async function handleGroupImageMessage({
  body,
  event,
  ctx,
  actor,
  privileged,
}) {
  const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;
  const groupId = actor?.groupId ?? currentGroupId(ctx, event);
  const sender = resolveSenderPhone(ctx, event);
  const forwarded =
    event?.isForwarded === true || ctx?.isForwarded === true;
  if (!groupId || !actor?.found) {
    return {
      handled: true,
      reply: {
        text: '此群組未綁定公司，請先由 會計 / ITE 用 /群組 綁定 <公司編號或公司名> 綁定。',
      },
    };
  }
  if (
    !forwarded &&
    (privileged || actor.role === 'we_super_admin')
  ) {
    log(
      `group admin upload ignored group=${groupId} sender=${sender}`,
    );
    return { handled: true };
  }
  const companyRole = await resolveCompanyRole(
    actor.company,
    sender,
    groupId,
    accountId,
    privileged,
  );
  if (
    !forwarded &&
    actor.role !== 'they_admin' &&
    (companyRole === 'viewer' ||
      ['accountant', 'company_admin', 'platform_admin'].includes(
        companyRole,
      ))
  ) {
    log(
      `staff/viewer upload ignored group=${groupId} sender=${sender} role=${companyRole}`,
    );
    return { handled: true };
  }
  if (
    !forwarded &&
    !['client_user', 'they_admin'].includes(actor.role) &&
    companyRole !== 'client_user'
  ) {
    return { handled: true };
  }
  const imagePath = inboundImagePathFromEvent(body, event, ctx);
  const intakeArgs = [
    'upload',
    'intake',
    '--company',
    actor.company,
    '--group-jid',
    groupId,
    '--account',
    accountId,
    '--uploader',
    sender || 'unknown',
    '--uploader-phone',
    sender ? `+${sender}` : '',
    '--source-message-id',
    String(
      event?.messageId ??
        ctx?.messageId ??
        `upload:${Date.now()}:${sender}`,
    ),
  ];
  if (!imagePath) {
    log(
      `upload media path missing group=${groupId} sender=${sender || '-'} body=${body.slice(0, 300)}`,
    );
    return {
      handled: true,
      reply: {
        text: '⚠️ 搵唔到呢個群組嘅上傳檔案，請再上傳一次。',
      },
    };
  }
  intakeArgs.push('--file', imagePath);
  const originalFilename = inboundOriginalFilename(event);
  if (originalFilename) {
    intakeArgs.push('--original-filename', originalFilename);
  }
  intakeArgs.push('--json');
  const result = await runAcc(intakeArgs);
  clearInvoiceState();
  if (result.status !== 'duplicate') {
    queueUploadBatchCard({
      company: actor.company,
      batchId: result.batchId,
      groupId,
      accountId,
    });
  }
  log(
    `upload intake batch=${result.batchId} item=${result.itemId} seq=${result.sequenceNo} status=${result.status} group=${groupId} file=${imagePath || 'latest'}`,
  );
  return { handled: true };
}

function eventHasImage(ctx, event) {
  const body = String(
    event?.content ?? event?.body ?? event?.cleanedBody ?? '',
  );
  if (isImageMessage(body)) return true;
  const mime = String(
    event?.mediaType ??
      event?.media?.mimeType ??
      event?.mimeType ??
      ctx?.mediaType ??
      '',
  );
  return mime.startsWith('image/');
}

function eventHasUploadFile(ctx, event) {
  const facts = [
    ...(Array.isArray(event?.media) ? event.media : []),
    ...(Array.isArray(event?.originalMedia)
      ? event.originalMedia
      : []),
    ...(Array.isArray(ctx?.media) ? ctx.media : []),
  ];
  return facts.some(
    (fact) =>
      fact?.kind === 'image' || fact?.kind === 'document',
  );
}

function eventHasUploadMedia(ctx, event) {
  return eventHasImage(ctx, event) || eventHasUploadFile(ctx, event);
}

function hasInboundImage(ctx, event) {
  return eventHasImage(ctx, event);
}

function isYesMessage(body) {
  return /\bYES\b/i.test(body);
}

function money(cents) {
  return `HK$${(cents / 100).toLocaleString('en-HK', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function duplicateReply(result) {
  const extraction = result.extraction ?? {};
  const lines = [];
  if (typeof extraction.amount_cents === 'number') {
    lines.push(`• 金額：${money(extraction.amount_cents)}`);
  }
  if (extraction.payment_date) {
    lines.push(`• 付款日期：${extraction.payment_date}`);
  }
  if (extraction.payer) {
    lines.push(`• 付款人：${extraction.payer}`);
  }
  if (extraction.payee) {
    lines.push(`• 收款方：${extraction.payee}`);
  }
  if (extraction.bank_reference) {
    lines.push(
      `• 銀行參考號碼：${extraction.bank_reference}`,
    );
  }
  if (extraction.invoice_number) {
    lines.push(`• 發票：${extraction.invoice_number}`);
  }
  if (extraction.quote_number) {
    lines.push(`• 報價：${extraction.quote_number}`);
  }
  if (result.paymentNumber) {
    lines.push(`• 付款：${result.paymentNumber}`);
  }
  if (!lines.length) {
    return '此付款通知影像已在系統中存在（相同 SHA-256），無需額外確認。';
  }
  return `已成功將付款通知影像匯入系統，辨識結果如下：\n\n${lines.join(
    '\n',
  )}\n\n此影像已在系統中存在（相同 SHA-256），無需額外確認。若需產生收據或進一步處理，請告知。`;
}

function pendingReply(result) {
  if (result.status === 'duplicate') {
    return duplicateReply(result);
  }
  if (result.status === 'needs_review' || result.status === 'unmatched') {
    const warnings = (result.extraction?.warnings ?? [])
      .slice(0, 3)
      .join(' ');
    return `Receipt needs review.${warnings ? ` ${warnings}` : ''} No payment was posted.`;
  }

  const invoice =
    result.match?.invoiceNumber || result.extraction?.invoice_number;
  const quote =
    result.match?.quoteNumber || result.extraction?.quote_number;
  const lines = [];
  if (invoice) {
    lines.push(`- Invoice ${invoice}`);
  } else if (quote) {
    lines.push(`- Quote ${quote}`);
  }
  lines.push(`- ${money(result.extraction.amount_cents)}`);
  lines.push(`- Date ${result.extraction.payment_date}`);
  if (result.extraction.payer) {
    lines.push(`- Payer ${result.extraction.payer}`);
  }
  if (result.paymentNumber) {
    lines.push(`- Pending payment ${result.paymentNumber}`);
  }
  lines.push('Reply YES to post.');
  return lines.join('\n');
}

function confirmedReply(result) {
  const lines = ['Receipt confirmed successfully. Details:', ''];
  if (result.paymentNumber) {
    lines.push(`- Payment Number: ${result.paymentNumber}`);
  }
  if (result.invoiceNumber) {
    lines.push(`- Invoice Number: ${result.invoiceNumber}`);
  }
  if (result.quoteNumber) {
    lines.push(`- Quote Number: ${result.quoteNumber}`);
  }
  return lines.join('\n');
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function writeState(state) {
  ensureDir();
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), {
    mode: 0o600,
  });
  try {
    fs.chmodSync(STATE_FILE, 0o600);
  } catch {
    // Best-effort permissions.
  }
}

function clearState() {
  try {
    fs.rmSync(STATE_FILE, { force: true });
  } catch {
    // Best-effort cleanup.
  }
}

const GOODS_STATE_FILE = path.join(STATE_DIR, 'goods-receipt-state.json');

function readGoodsState() {
  try {
    return JSON.parse(fs.readFileSync(GOODS_STATE_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function writeGoodsState(state) {
  ensureDir();
  fs.writeFileSync(GOODS_STATE_FILE, JSON.stringify(state, null, 2), {
    mode: 0o600,
  });
  try {
    fs.chmodSync(GOODS_STATE_FILE, 0o600);
  } catch {
    // Best-effort permissions.
  }
}

function clearGoodsState() {
  try {
    fs.rmSync(GOODS_STATE_FILE, { force: true });
  } catch {
    // Best-effort cleanup.
  }
}

const goodsReceiptCommands = createGoodsReceiptCommands({
  runAcc,
  getState: readGoodsState,
  setState: writeGoodsState,
  clearState: clearGoodsState,
  log,
  errorMessage,
  maxAgeMs: MAX_STATE_AGE_MS,
});

function readInvoiceState() {
  try {
    return JSON.parse(
      fs.readFileSync(INVOICE_STATE_FILE, 'utf8'),
    );
  } catch {
    return null;
  }
}

function writeInvoiceState(state) {
  ensureDir();
  fs.writeFileSync(
    INVOICE_STATE_FILE,
    JSON.stringify(state, null, 2),
    { mode: 0o600 },
  );
  try {
    fs.chmodSync(INVOICE_STATE_FILE, 0o600);
  } catch {
    // Best-effort permissions.
  }
}

function clearInvoiceState() {
  try {
    fs.rmSync(INVOICE_STATE_FILE, { force: true });
  } catch {
    // Best-effort cleanup.
  }
}

async function conversationCount(accountId) {
  const id = String(accountId ?? DEFAULT_ACCOUNT_ID);
  const file = path.join(STATE_DIR, `conversation-count-${id}.json`);
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const count = Number(raw?.count);
    return Number.isFinite(count) ? count : null;
  } catch {
    return null;
  }
}

function isWhatsApp(ctx) {
  const channel = String(ctx?.channel ?? ctx?.channelId ?? '');
  return !channel || channel.startsWith('whatsapp');
}

function isWhatsAppCommand(ctx, event) {
  const channel = String(
    event?.channel ?? ctx?.channelId ?? ctx?.channel ?? '',
  ).toLowerCase();
  // The bridge is responsible for account selection. The router must accept
  // every configured bridge account; company identity comes from the group
  // binding (or the active company in DM), never from the account ID.
  return !channel || channel.includes('whatsapp') || Boolean(ctx?.accountId);
}

function resolveSenderPhone(ctx, event) {
  // WhatsApp now addresses many DMs/group participants by LID. Prefer the
  // resolved phone number when Baileys supplies it, then fall back to the
  // raw sender JID.
  return (
    normalizePhone(
      ctx?.senderPhone ?? event?.senderPhone ?? '',
    ) ||
    normalizePhone(ctx?.senderId ?? event?.senderId)
  );
}

function isOwner(ctx) {
  const identities = [ctx?.senderId, ctx?.senderPhone]
    .map(normalizePhone)
    .filter(Boolean);
  return (
    ctx?.senderIsOwner === true ||
    !ctx?.senderId ||
    identities.includes(OWNER_PHONE) ||
    Boolean(OWNER_LID && identities.includes(OWNER_LID))
  );
}

function tokenize(input) {
  const normalized = String(input ?? '')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'");
  const tokens = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match;
  while ((match = re.exec(normalized))) {
    tokens.push(match[1] ?? match[2] ?? match[3]);
  }
  return tokens;
}

function parseCommand(body) {
  const raw = String(body ?? '').trim();
  if (!raw) return null;
  const explicit = raw.startsWith('/');
  const text = explicit ? raw.slice(1).trim() : raw;
  const tokens = tokenize(text);
  if (!tokens.length) return null;
  return {
    verb: tokens[0].toLowerCase(),
    args: tokens.slice(1),
    raw,
    explicit,
  };
}

function parseOptions(tokens) {
  const options = new Map();
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const value = tokens[i + 1];
    if (value === undefined || value.startsWith('--')) {
      options.set(key, '');
    } else {
      options.set(key, value);
      i += 1;
    }
  }
  return options;
}

function companyHeading(company) {
  const code = company?.code ?? '-';
  const name =
    company?.legalName ??
    company?.legal_name ??
    company?.displayName ??
    code;
  return name && name !== code ? name : code;
}

function bankLines(company) {
  const bank = company?.bank ?? {};
  return [
    `- Bank: ${bank.bankName ?? '-'}`,
    `- Account name: ${bank.accountName ?? '-'}`,
    `- Account number: ${bank.accountNumber ?? '-'}`,
    `- FPS: ${bank.fpsId ?? '-'}`,
  ];
}

function basicHelpText() {
  return `📦 入貨（AI 入庫單）
傳送手寫送貨單相片，caption 打「入貨」
Bot 回覆產品清單 → 回覆 yes → 輸入供應商 → 自動出進貨單 PDF

📄 單據
報價 ABC Co.
Server 1@1000
Detail
Server 1@2000
Detail
（手機直接按 Enter 換行）
（報價／發票都可以）

📥 上載歸檔
上載 — 準備歸檔
上載 清單 — 睇未處理批次
配單 7 <發票號> — 配對發票（7 = 上載批次項目編號；只限收據）
入數 — 收據入帳 + 上雲端；其他／供應商單只上雲端
入數 1,3 — 只入數指定項目
目錄 [子資料夾] — 生成雲端資料夾大綱（Markdown 檔案）
傳送 <檔名，唔使副檔名> — 直接抽取檔案（例：/傳送 AAA）

🔁 自動出單
先喺已出嘅報價／發票訊息回覆，再打：
/自動出單 新增 每月 1號 09:00
= 每月 1 號 09:00 自動出單。
（可選 [到期日數]，例如 30）
每週 週一 09:00 = 逢星期一 09:00
每日 09:00 = 每日 09:00
每年 3 1 09:00 = 每年 3 月 1 日 09:00
（每日／每週／每年 同樣做法）

/自動出單 清單
/自動出單 執行 <報價號／發票號> [強制]`;
}

function clientHelpText() {
  return `👋 你可以（指令有冇 / 都得）：

📄 單據
項目格式：<服務> <數量>@<單價>（1@1000 = 數量 1，單價 1000）
新格式（客名第一行）：
報價 ABC Co.
Server 1@1000
Detail
Server 1@2000
Detail
（手機直接按 Enter 換行）
舊格式：報價 serverA 1@1000
報價 qwe service 1@1000 → 客名=qwe，並記住做預設客戶
發票 serverA 1@1000 — 直接出發票
收據 INV-... / 報價號 — 獨立收據
報價 <15位報價號> / 報價 接受 <15位報價號>
要 / 要報價 — 發送最近報價單 PDF
多字服務名用 "..."；每行一個項目，冇 @ 嘅行 = 說明

📁 檔案
/目錄 [子資料夾]
/已歸檔 /已歸檔 <資料夾> /已歸檔 記錄
/攞檔 <代號|檔名|文件號碼>
/搵 <關鍵字>
/打包 <資料夾> [篩選]
/傳送 <檔名>

📥 上載歸檔
影相、轉發相、上載 PDF／文件都得
/上載 清單 /上載 [項目] — 預設其他（只歸檔）；要入帳收款用 /上載 1 收據
/唔要 /唔要 2 /唔要 全部
/改 /配單 /入數 — 預設其他只歸檔；收據才要 /配單

⏰ 提醒
/提醒 9-Mar-2027 10:00 開會
/提醒 每日 09:00 飲水
/提醒 每週 週一 09:00 開會
/提醒 清單
/提醒 刪除 <編號>

🔁 自動出單
/自動出單 私訊 開|關 [編號] — 自己收唔收副本
（新增／清單／執行／暫停 由 會計 / ITE 處理）

👤 /說明、/說明 全部、/我的資料
/接受 <邀請碼> — 接受邀請（如有）

公司設定、權限、其他會計操作由 會計 / ITE 處理。`;
}

function helpText() {
  return `🤖 政行助手 (Lobster Accounting)
指令有冇 / 都得；圖片／要 照舊。

📄 單據（有冇 / 都得）
項目格式：<服務> <數量>@<單價>（1@1000 = 數量 1，單價 1000）
每行一個項目；冇 @ 嘅行 = 上一個項目嘅說明
新格式（客名第一行）：
報價 ABC Co.
Server 1@1000
Detail
Server 1@2000
Detail
（手機直接按 Enter 換行）
舊格式：/報價 <客戶名或3位客戶號> <服務> <數量>@<單價> [每行一個項目...]
群組已綁客戶：/報價 <服務> <數量>@<單價> ...（客戶自動帶入）
可選客戶：報價 qwe service 1@1000 → 記住 qwe 做預設客戶
之後報價 serverC 2@123 會自動用 qwe；多字服務名用 "..."
客戶公司唔存在會自動建立；已存在會直接重用。
/報價 <15位報價號> — 取回報價 PDF（舊 12 位仍可）
/報價 接受 <15位報價號> — 接受報價，之後才可以 /發票
/報價 由發票 <發票號> — 由發票反向建立報價
/報價 清單｜/報價 睇 <報價號>
/發票 <發票號> — 發票 PDF
/發票 <完整15位報價版本> — 預覽 + 要；未接受會先接受再出發票
/發票 <服務> <數量>@<單價> ... — 直接出發票（先建立 + 接受報價；支援客名第一行）
/發票 <日期號> — 舊式發票日期號（例：2026012404）
/發票 清單｜/發票 睇 <發票號>｜/發票 預覽 <報價版本>
/收據 RCT-... — 真收據 PDF（有付款記錄）
/收據 INV-... / 報價號 / items — 獨立收據 PDF（支援客名第一行）
要 / 要報價 — 發送最近報價單 PDF

🔎 掃描紀錄
/掃描 — 最新掃描紀錄
/掃描 清單 — 最近 10 個
/掃描 <rin_...> — 指定紀錄

📁 檔案
/目錄 [子資料夾] — 生成雲端資料夾大綱（Markdown 檔案）
/傳送 <檔名，唔使副檔名> — 直接發送檔案（例：/傳送 AAA）
/已歸檔 — 列出已歸檔資料夾
/已歸檔 <資料夾> — 睇資料夾內容
/已歸檔 記錄 — 今個群組已歸檔嘅批次／資料夾
/已歸檔 記錄 <批次號> — 批次項目 + 雲端路徑
/已歸檔 記錄 YYYY-MM — 按月份
/已歸檔 記錄 全部 — 全公司（公司管理員）
/攞檔 <代號|檔名|文件號碼|最近發票> — 發送檔案
/搵 <檔名|文件號碼|關鍵字> — 搜尋檔案
/打包 <資料夾> [篩選] — 壓縮大量檔案一次發送
或者直接講：睇下呢個群組有咩資料夾 / 攞 <檔名>

📥 上載歸檔
/上載 清單 — 睇未處理批次
/上載 [項目] [收據|發票|供應商單|其他] — 準備批次（預設其他：只歸檔；要入帳收款用 收據）
/唔要 — 列出項目，然後 /唔要 2；/唔要 全部 清批次
/改 30 2026-07-17 123456 B_Customer CLIENT01 — 人手改掃描結果（單一項目）
/改 7 30 2026-07-17 123456 B_Customer CLIENT01 — 指定項目
/改 7 金額=30 日期=2026-07-17 — 欄位版本
/改 7 到期日=2027-03-31 — 改 BR／文件到期日
/配單 7 <發票號> — 配對發票（7 = 上載批次項目編號；只對收據生效）
/入數 — 收據入帳 + 上雲端；發票／報價／供應商單／其他只上雲端
/入數 1,3 — 只入數指定項目
（只有 會計 / ITE 可以 /上載 /入數 /改 /配單）
客戶可以影相、轉發相、上載 PDF／文件做歸檔
轉發文件（包括員工轉發）都會入客戶歸檔批次；直接員工上載仍忽略
支援 JPG/PNG/WebP/PDF（掃描）；docx/xlsx 會抽文字；失敗只歸檔
類型：收據會入帳；發票／供應商單／其他只上雲端，唔入帳

🪪 文件續期（BR 等）
/續期 清單 — 睇到期日同剩餘日數
/續期 新增 商業登記 2027-03-31 [公司名] — 人手加入
/續期 完成 <編號> — 標記已續期
/續期 取消 <編號> — 取消提醒
（/入數 商業登記 後自動建立；到期前 30/14/7 日發提醒）

📊 帳目查詢
/會計科目
/客戶供應商 清單 [客戶|供應商|全部]
/報價 清單 | /報價 睇 <報價號>
/發票 清單 | /發票 睇 <發票號> | /發票 預覽 <報價版本>
/供應商單 清單 | /供應商單 睇 <單號>
/收支 清單 | /收支 睇 <編號>
/分錄 清單 [YYYY-MM] | /分錄 睇 <編號>
/退款單 清單 [未用] | /退款單 睇 <編號>
/期初 睇 [年份]
/報表 試算表 [YYYY-MM-DD]
/報表 現金簿 [YYYY-MM] [科目]
/報表 日記帳 [YYYY-MM]
/報表 應收帳齡|應付帳齡 [YYYY-MM-DD]
/報表 損益表 [YYYY-MM]
/報表 資產負債表 [YYYY-MM-DD]
/月結 清單 | /月結 檢查 [YYYY-MM]
/年結 清單 | /年結 睇 [年份]
/紀錄 清單 [--由 ... --至 ...]
/對數 格式 | /對數 紀錄 [YYYY-MM] | /對數 [YYYY-MM]
/用戶 清單 | /用戶 邀請
/雲端 狀態 | /雲端 備份清單 | /雲端 平台備份清單
/群組 搵

💳 銀行對數
/對數 匯出 YYYY-MM [戶口] — 匯出 CSV

🏢 會計公司
/會計公司 — 睇目前設定檢查
/會計公司 清單 — 列出所有會計公司
/會計公司 檢查 — 同 /會計公司
/會計公司 設管理員 98765432 — 設平台管理員（8位電話，唔使 +852）
/會計公司 降為客戶 98765432 — 降做客戶
/會計公司 取消管理員 98765432 — 取消管理員
/會計公司 邀請 客戶 98765432 — 邀請客戶
/會計公司 邀請 會計 98765432 — 邀請會計
/會計公司 邀請 管理員 98765432 — 邀請公司管理員
/會計公司 邀請 平台管理員 98765432 — 邀請平台管理員
/會計公司 職級 設定 98765432 <客戶|會計|檢視|管理員|平台管理員>
/會計公司 邀請清單 — 待接受／已接受邀請
/接受 <邀請碼> — 接受邀請

📊 系統狀態
/狀態 — 備份／還原／雲端／磁碟／警示
/監察 — 同 /狀態

🏢 公司
/公司 清單 — 客戶清單；群組內用群組綁定公司
/公司 會計公司清單 — 列出會計公司（LAC...）
/公司 目前 — 目前公司；群組內顯示群組綁定公司
/公司 <公司> — 私訊切換會計公司；群組內唔可以切去其他公司
/公司 <公司> 睇 — 睇公司（可讀）
/公司 <公司> 改名 <名稱> — 改名（管理員）
/公司 <公司> 編號 睇 — 睇公司號
/公司 <公司> 編號 設定 <號碼> — 設定 3 位公司號
/公司 <公司> 銀行 睇 — 睇銀行資料
/公司 <公司> 銀行 設定 --銀行名 ... — 設定銀行資料
/會計 說明 — 同 /說明
/會計 公司 ... — 同 /公司 ...
/公司 說明 — 公司指令用法

👥 群組
/群組 綁定 "AA Co." [名稱] — 第一次一定要報價（直引號或 “ ” 都得）；開群組嘅建立者會自動成為平台管理員
/群組 綁定 <公司編號> [名稱] — 公司名冇空格／標點可以唔引用
/群組 睇 — 睇群組綁定
/群組 職級 清單 — 睇各人群組職級
/群組 職級 設定 66771933 管理員 — 設群組職級（管理員／會計／檢視／客戶）
/群組 邀請 https://chat.whatsapp.com/... — 設定客用加入連結
公司名稱：ABC Ltd — 設定公司名
（群組職級跟群組，唔會因為轉公司而消失；冇記錄 = 客戶）

⏰ 提醒
/提醒 日期 時間 事項（例：/提醒 9-Mar-2027 10:00 開會）
/提醒 每日 時間 事項（例：/提醒 每日 09:00 飲水）
/提醒 每週 星期 時間 事項（例：/提醒 每週 週一 09:00 開會）
/提醒 每月 幾號 時間 事項（例：/提醒 每月 1號 09:00 交租）
/提醒 新聞 時間 主題（例：/提醒 新聞 08:00 人工智能新聞）
/提醒 清單
/提醒 刪除 <編號>
/提醒 事項 改為 日期 時間

🔁 自動出單
先喺已出嘅報價／發票訊息回覆，再打：
/自動出單 新增 每月 1號 09:00 [到期日數]
/自動出單 新增 每月 1號 09:00
= 每月 1 號 09:00 自動出單。
每月 1號 09:00 = 每月 1 號 09:00
每週 週一 09:00 = 逢星期一 09:00
每日 09:00 = 每日 09:00
每年 3 1 09:00 = 每年 3 月 1 日 09:00
[到期日數] = 發票到期日數（例如 30）
/自動出單 清單
/自動出單 執行 <報價號／發票號|編號> [強制]
/自動出單 暫停／恢復／刪除 <編號>
/自動出單 群組 <編號> — 喺目標群組設定發送去向
/自動出單 私訊 開|關 [編號] — 個人選擇收／唔收副本

🔐 管理員
/管理員 新增 <號碼> — 設為管理員
/管理員 移除 <號碼> — 移除管理員
/授權 <號碼> — 授權可問問題
/授權 全部 — 開放群組內所有人（群組內用）
/取消全部授權 — 關閉群組「所有人可問」（群組內用）
/移除授權 <號碼> — 移除授權
/封鎖 <號碼> — 封鎖
/解封 <號碼> — 解除封鎖
/名單 — 查看名單與總對話數
/授權群組 — 授權當前群組（群組內用）
/取消群組授權 — 移除當前群組授權（群組內用）
/移除群組授權 — 移除群組授權（實際退群請喺 WhatsApp 手動）
/我的資料 — 睇發送者編號／電話（本地8位，冇 +852）／職級／對話編號
/說明 — 本說明
/說明 全部 — 出晒所有指令（包括其他職級可用嘅）

🧾 會計
報價、發票、收據、供應商單、收支、分錄、期初、報表、月結、銀行 CSV、PDF、雲端。
（指令有冇 / 都得；收據相片回 要 仍有效。）

🎓 教育／課程管理
/學費 清單 [YYYY-MM]｜/學費 出單 YYYY-MM｜/學費 睇 <發票號>
/學費 催繳｜/學費 提醒
影相 caption 打「學費收據」→ 收據核對；/收據核對 確認 <編號>｜配單｜拒絕
/點名 <班別> <日期> <學生:present|absent|late|leave>
/請假 <報讀編號> <日期>；/補堂 安排｜清單｜完成｜取消
/家長對帳單 <學生> <YYYY-MM>；/時間表 [班別]
/學生 清單｜/報讀 <學生> <課程> [班別]；/教育 說明

🔧 只限指令列（唔喺 WhatsApp 提供）
建立／修改：報價 重編號、發票 按版本開立、發票／供應商單 作廢、退款單 開立／核銷／取消核銷／作廢、供應商單 新增、收支 新增／確認、分錄 新增／沖銷、期初 設定／確認／匯入／範本、月結 結帳、年結 結帳、對數 匯入／自動配對／人手配對、用戶 設職級／邀請／撤銷／停用／啟用
匯出／維運：紀錄 匯出、對數 匯出、列印 *、雲端 連接／上載／移動／同步／備份／還原／中斷／測試／上載服務、掃描 準確度測試、監察 檢查、續期 到期／標記
內部：用戶 建立負責人／接受待處理／解析／檢查、公司 通道 設定／清單、群組 職級 設定

⚙️ Claude Code
/status、/whoami、/new、/reset、/stop、/model、/compact、/commands`;
}

function myIdReply(ctx, event, extra = {}) {
  const senderId = ctx?.senderId ?? event?.senderId ?? '-';
  const senderPhone = formatLocalPhone(
    ctx?.senderPhone ?? event?.senderPhone ?? '',
  );
  const lines = [
    `👤 Sender ID: ${senderId}`,
    `📱 Sender phone: ${
      senderPhone || '（未解析，只有 LID）'
    }`,
    `💬 Chat: ${
      ctx?.conversationId ??
      event?.chatId ??
      event?.conversationId ??
      '-'
    }`,
    `📱 Channel: ${
      ctx?.channel ?? ctx?.channelId ?? event?.channel ?? '-'
    }`,
    `🔑 Account: ${ctx?.accountId ?? event?.accountId ?? '-'}`,
  ];
  if (extra.companyRole) {
    lines.push(`🛡️ Company role: ${extra.companyRole}`);
  }
  if (extra.privileged) {
    lines.push('👑 Bot admin / owner: yes');
  }
  if (extra.groupActor?.found) {
    const groupCompany =
      typeof extra.groupActor.company === 'string'
        ? extra.groupActor.company
        : extra.groupActor.company?.code;
    lines.push(
      `👥 Group company: ${groupCompany || '-'}`,
    );
    lines.push(
      `🧑‍💼 Group role: ${extra.groupActor.role ?? '-'}`,
    );
  } else if (extra.isGroup) {
    lines.push('👥 Group company: 未綁定');
  }
  lines.push(
    'ℹ️ 權限用 sender phone 辨認；LID 只係 WhatsApp 內部 ID。',
  );
  return lines.join('\n');
}

async function handleCompanyCommand(args, ctx, options = {}) {
  const canManage = options.companyAdmin === true || isOwner(ctx);
  const canRead =
    canManage || options.reportReader === true;
  const boundCompany = String(options.company ?? '')
    .trim()
    .toUpperCase();
  const isGroup = options.isGroup === true;
  const sub = args[0];
  if (!sub || sub.toLowerCase() === 'help') {
    return { text: helpText() };
  }

  const action = sub.toLowerCase();
  if (action === 'list' || action === 'customers') {
    if (!canRead) {
      return { text: '⛔ 你嘅 role 唔可以睇公司名單。' };
    }
    if (isGroup && !boundCompany) {
      return { text: UNBOUND_GROUP_MESSAGE };
    }
    const active = boundCompany || (await currentCompanyCode());
    let companyRow;
    try {
      const companyResult = boundCompany
        ? await runAcc([
            'company',
            'show',
            '--code',
            boundCompany,
            '--json',
          ])
        : await runAcc(['company', 'current', '--json']);
      companyRow = companyResult.company;
    } catch (error) {
      return {
        text: `搵唔到公司 ${active}：${errorMessage(error)}`,
      };
    }
    const result = await runAcc([
      'party',
      'list',
      '--company',
      active,
      '--json',
    ]);
    const rows = Array.isArray(result.parties) ? result.parties : [];
    const customers = rows.filter(
      (party) =>
        party.type === 'customer' || party.type === 'both',
    );
    const header = `🏢 ${formatCompanyLabel(companyRow)} 客戶清單`;
    const source = isGroup ? '（group 綁定）' : '（DM）';
    if (!customers.length) {
      return {
        text: `${header}\n${source}\n未有任何客戶公司。用 /報價 <公司> <服務> <數量>@<單價> 建立。`,
      };
    }
    const sorted = [...customers].sort(
      (a, b) =>
        String(a.partyNo ?? '').localeCompare(
          String(b.partyNo ?? ''),
        ) || String(a.name).localeCompare(String(b.name)),
    );
    return {
      text: [
        header,
        source,
        ...sorted.map(
          (party, index) =>
            `${party.partyNo ?? String(index + 1).padStart(3, '0')} ${party.name}`,
        ),
      ].join('\n'),
    };
  }

  if (action === 'tenants') {
    if (!canRead) {
      return { text: '⛔ 你嘅 role 唔可以睇會計公司名單。' };
    }
    const result = await runAcc(['company', 'list', '--json']);
    const rows = Array.isArray(result.companies)
      ? result.companies
      : [];
    if (!rows.length) {
      return { text: '未有任何會計公司。' };
    }
    return {
      text: rows
        .map((company, index) => {
          const name =
            company.displayName ??
            company.legalName ??
            company.code;
          const number =
            company.companyNo ??
            String(index + 1).padStart(3, '0');
          return `${number} ${name}`;
        })
        .join('\n'),
    };
  }

  if (action === 'current') {
    if (!canRead) {
      return { text: '⛔ 你嘅 role 唔可以睇目前公司。' };
    }
    if (isGroup && !boundCompany) {
      return { text: UNBOUND_GROUP_MESSAGE };
    }
    let companyRow;
    try {
      const result = boundCompany
        ? await runAcc([
            'company',
            'show',
            '--code',
            boundCompany,
            '--json',
          ])
        : await runAcc(['company', 'current', '--json']);
      companyRow = result.company;
    } catch (error) {
      return {
        text: `搵唔到公司 ${boundCompany || '-'}：${errorMessage(error)}`,
      };
    }
    const lines = [
      companyContextLine(
        companyRow,
        isGroup ? 'group' : 'dm',
      ),
    ];
    if (isGroup) {
      lines.push(`Group: ${options.groupId || '-'}`);
    }
    lines.push(...bankLines(companyRow));
    return { text: lines.join('\n') };
  }

  const requestedCode = options.explicit
    ? sub.toUpperCase()
    : sub;
  if (!COMPANY_CODE_RE.test(requestedCode)) {
    return {
      text: '公司 code 只可以用 2-8 位大寫英文字母/數字，例如 ACME、LAC。',
    };
  }

  const command = args[1]?.toLowerCase();
  const switchDecision = decideCompanySwitch({
    isGroup,
    boundCompany,
    requestedCode,
  });
  if (switchDecision.action === 'unbound') {
    return { text: switchDecision.message };
  }
  if (switchDecision.action === 'blocked') {
    return { text: switchDecision.message };
  }
  if (
    switchDecision.action === 'already' &&
    !command
  ) {
    return { text: switchDecision.message };
  }
  const code = requestedCode;

  if (!command) {
    if (!canManage) {
      return { text: '⛔ 你嘅 role 唔可以切換/建立公司。' };
    }
    const ensured = await runAcc([
      'company',
      'ensure',
      '--code',
      code,
      '--name',
      code,
      '--json',
    ]);
    const used = await runAcc([
      'company',
      'use',
      '--code',
      code,
      '--json',
    ]);
    activeCompanyCache = { code: null, at: 0 };
    const company = used.company ?? ensured.company;
    const lines = [`✅ 已切換公司：${companyHeading(company)}`];
    if (ensured.created) {
      lines.push(
        '（公司唔存在，已自動建立；名稱暫用公司 code，可用 /公司 CODE 改名 "公司名"。）',
      );
    }
    lines.push(...bankLines(company));
    return { text: lines.join('\n') };
  }

  if (command === 'show') {
    if (!canRead) {
      return { text: '⛔ 你嘅 role 唔可以睇公司資料。' };
    }
    const result = await runAcc([
      'company',
      'show',
      '--code',
      code,
      '--json',
    ]);
    return {
      text: `🏢 公司資料\n${formatCompanyLabel(result.company)}\n${bankLines(result.company).join('\n')}`,
    };
  }

  if (command === 'rename') {
    if (!canManage) {
      return { text: '⛔ 你嘅 role 唔可以改公司名。' };
    }
    const name = args.slice(2).join(' ').trim();
    if (!name) {
      return { text: '用法：/公司 <公司> 改名 <名稱>' };
    }
    const result = await runAcc([
      'company',
      'rename',
      '--code',
      code,
      '--name',
      name,
      '--json',
    ]);
    return { text: `✅ 已改名：${companyHeading(result.company)}` };
  }

  if (command === 'number') {
    const numberAction = args[2]?.toLowerCase();
    if (!numberAction || numberAction === 'show') {
      if (!canRead) {
        return { text: '⛔ 你嘅 role 唔可以睇公司號。' };
      }
      const result = await runAcc([
        'company',
        'show',
        '--code',
        code,
        '--json',
      ]);
      return {
        text: `🏢 ${code} 公司號：${result.company?.companyNo ?? '-'}`,
      };
    }
    if (!canManage) {
      return { text: '⛔ 你嘅 role 唔可以改公司號。' };
    }
    const number = args[3];
    if (numberAction !== 'set' || !number) {
      return { text: '用法：/公司 <公司> 編號 睇 或 /公司 <公司> 編號 設定 <號碼>' };
    }
    const result = await runAcc([
      'company',
      'number',
      'set',
      '--code',
      code,
      '--number',
      number,
      '--json',
    ]);
    return {
      text: `✅ 公司號已設定：${result.company?.companyNo ?? number} ${result.company?.code ?? code}`,
    };
  }

  if (command === 'bank') {
    const bankAction = args[2]?.toLowerCase();
    if (!bankAction || bankAction === 'show') {
      if (!canRead) {
        return { text: '⛔ 你嘅 role 唔可以睇銀行資料。' };
      }
      const result = await runAcc([
        'company',
        'bank',
        'show',
        '--code',
        code,
        '--json',
      ]);
      return {
        text: `🏦 銀行資料\n${companyHeading(result.company)}\n${bankLines(result.company).join('\n')}`,
      };
    }
    if (bankAction === 'set') {
      if (!canManage) {
        return { text: '⛔ 你嘅 role 唔可以改銀行資料。' };
      }
      const options = parseOptions(args.slice(3));
      const known = new Set([
        'bank-name',
        'account-name',
        'account-number',
        'fps-id',
      ]);
      const unknown = [...options.keys()].filter((key) => !known.has(key));
      if (unknown.length) {
        return { text: `唔認識嘅選項：${unknown.join(', ')}` };
      }
      if (!options.size) {
        return {
          text: '用法：/公司 <公司> 銀行 設定 --銀行名 "HSBC" --戶名 "ACME Ltd" --戶口號碼 "123-456-789" --轉數快號碼 "FPS-123"',
        };
      }
      if ([...options.values()].some((value) => !value)) {
        return { text: '每個 --選項 都要有值。' };
      }
      const accArgs = ['company', 'bank', 'set', '--code', code, '--json'];
      for (const [key, value] of options) {
        accArgs.push(`--${key}`, value);
      }
      const result = await runAcc(accArgs);
      return {
        text: `✅ 已更新銀行資料\n${companyHeading(result.company)}\n${bankLines(result.company).join('\n')}`,
      };
    }
    return {
      text: '用法：/公司 <公司> 銀行 睇 或 /公司 <公司> 銀行 設定 --銀行名 ...',
    };
  }

  return {
    text: `唔認識嘅公司指令：${command}\n打 /公司 說明 睇用法。`,
  };
}

function reminderContext(ctx, event) {
  const sessionGroupId = groupIdFromSessionKey(
    ctx?.sessionKey ?? event?.sessionKey,
  );
  const isGroup =
    Boolean(sessionGroupId) ||
    event?.isGroup === true ||
    String(ctx?.conversationId ?? '').includes('@g.us');
  const chatKey = String(
    sessionGroupId ||
      ctx?.conversationId ||
      event?.chatId ||
      ctx?.senderId ||
      '',
  );
  const senderPhone = resolveSenderPhone(ctx, event);
  const target = String(
    isGroup
      ? sessionGroupId || ctx?.conversationId || event?.chatId || ''
      : senderPhone
        ? `+${senderPhone}`
        : '',
  );
  return {
    file: REMINDERS_FILE,
    chatKey,
    target,
    channel: 'whatsapp',
    accountId: ctx?.accountId ?? DEFAULT_ACCOUNT_ID,
    sender: senderPhone,
    isGroup,
  };
}

async function handleAdminCommand(verb, args, ctx, event, access, groupInfo) {
  const arg = String(args.join(' ') ?? '').trim();
  const phone = normalizePhone(arg);
  const groupId = String(groupInfo?.groupId ?? '').trim();
  const inGroup = groupInfo?.isGroup === true && Boolean(groupId);

  const usageLabels = {
    admin: '/管理員 新增',
    unadmin: '/管理員 移除',
    allow: '/授權',
    remove: '/移除授權',
    ban: '/封鎖',
    unban: '/解封',
  };
  const requirePhone = () =>
    phone.length >= 8
      ? null
      : '用法：' + (usageLabels[verb] ?? '/' + verb) + ' <電話號碼>';

  switch (verb) {
    case 'admin': {
      const usage = requirePhone();
      if (usage) return { text: usage };
      if (access.admins.includes(phone)) {
        return { text: `ℹ️ ${phone} 已經係管理員。` };
      }
      addUnique(access.admins, phone);
      saveAccess(ACCESS_FILE, access);
      return { text: `✅ 已將 ${phone} 設為管理員` };
    }
    case 'unadmin': {
      const usage = requirePhone();
      if (usage) return { text: usage };
      if (phone === access.owner) {
        return { text: '⛔ 種子 owner 不可移除。' };
      }
      access.admins = removeValue(access.admins, phone);
      saveAccess(ACCESS_FILE, access);
      return { text: `✅ 已移除 ${phone} 的管理員權限` };
    }
    case 'allow': {
      if (arg.toLowerCase() === 'all') {
        if (!inGroup) return { text: '/授權 全部 只在群組內使用' };
        if (!access.groups.includes(groupId)) {
          access.groups.push(groupId);
        }
        if (!access.groupOpen.includes(groupId)) {
          access.groupOpen.push(groupId);
        }
        saveAccess(ACCESS_FILE, access);
        return { text: '✅ 已開放此群組，群內所有人現在都可以問問題' };
      }
      const usage = requirePhone();
      if (usage) return { text: '用法：/授權 <電話號碼> 或 /授權 全部' };
      addUnique(access.allowlist, phone);
      saveAccess(ACCESS_FILE, access);
      return { text: `✅ 已授權 ${phone}（可問問題）` };
    }
    case 'closeall': {
      if (!inGroup) return { text: '/取消全部授權 只在群組內使用' };
      access.groupOpen = access.groupOpen.filter((id) => id !== groupId);
      saveAccess(ACCESS_FILE, access);
      return { text: '✅ 已關閉此群組的「所有人可問」' };
    }
    case 'remove': {
      const usage = requirePhone();
      if (usage) return { text: usage };
      access.allowlist = removeValue(access.allowlist, phone);
      saveAccess(ACCESS_FILE, access);
      saveReminders(
        REMINDERS_FILE,
        loadReminders(REMINDERS_FILE).filter(
          (reminder) => normalizePhone(reminder.owner) !== phone,
        ),
      );
      return { text: `✅ 已移除 ${phone} 的授權（已取消佢嘅提醒）` };
    }
    case 'ban': {
      const usage = requirePhone();
      if (usage) return { text: usage };
      if (phone === access.owner) {
        return { text: '⛔ 不可以封鎖 owner。' };
      }
      addUnique(access.blocklist, phone);
      access.allowlist = removeValue(access.allowlist, phone);
      saveAccess(ACCESS_FILE, access);
      saveReminders(
        REMINDERS_FILE,
        loadReminders(REMINDERS_FILE).filter(
          (reminder) => normalizePhone(reminder.owner) !== phone,
        ),
      );
      return { text: `✅ 已封鎖 ${phone}（已取消佢嘅提醒）` };
    }
    case 'unban': {
      const usage = requirePhone();
      if (usage) return { text: usage };
      access.blocklist = removeValue(access.blocklist, phone);
      saveAccess(ACCESS_FILE, access);
      return { text: `✅ 已解除封鎖 ${phone}` };
    }
    case 'list': {
      const admins = access.admins.length ? access.admins.join(', ') : '無';
      const allowed = access.allowlist.length
        ? access.allowlist.join(', ')
        : '無';
      const blocked = access.blocklist.length
        ? access.blocklist.join(', ')
        : '無';
      const groups = access.groups.length
        ? access.groups.join('\n')
        : '無';
      const conversations = await conversationCount(
        ctx?.accountId ?? DEFAULT_ACCOUNT_ID,
      );
      return {
        text: `📋 管理員：${admins}\n受權名單：${allowed}\n黑名單：${blocked}\n已授權群組：${groups}\n總對話數：${
          conversations ?? '-'
        }`,
      };
    }
    case 'addgroup': {
      if (!inGroup) return { text: '此指令只在群組內使用' };
      if (!access.groups.includes(groupId)) access.groups.push(groupId);
      saveAccess(ACCESS_FILE, access);
      return {
        text: '✅ 已授權此群組，群內成員可用「!」前綴或 @我 提問',
      };
    }
    case 'ungroup': {
      if (!inGroup) return { text: '此指令只在群組內使用' };
      access.groups = access.groups.filter((id) => id !== groupId);
      access.groupOpen = access.groupOpen.filter((id) => id !== groupId);
      saveAccess(ACCESS_FILE, access);
      saveReminders(
        REMINDERS_FILE,
        loadReminders(REMINDERS_FILE).filter(
          (reminder) => reminder.chatKey !== groupId,
        ),
      );
      return {
        text: '✅ 已移除此群組的授權，之後需重新授權才能提問',
      };
    }
    case 'leave': {
      if (!inGroup) return { text: '此指令只在群組內有效' };
      access.groups = access.groups.filter((id) => id !== groupId);
      access.groupOpen = access.groupOpen.filter((id) => id !== groupId);
      saveAccess(ACCESS_FILE, access);
      saveReminders(
        REMINDERS_FILE,
        loadReminders(REMINDERS_FILE).filter(
          (reminder) => reminder.chatKey !== groupId,
        ),
      );
      return {
        text: '✅ 已移除呢個群組嘅授權。Bridge 唔可以直接退群，請喺 WhatsApp 手動退出。',
      };
    }
    default:
      return { text: '未知管理指令。' };
  }
}

function chatTarget(ctx, event) {
  const conversation = String(
    ctx?.conversationId ?? event?.chatId ?? '',
  ).trim();
  const sender = String(
    resolveSenderPhone(ctx, event) || '',
  ).trim();
  const senderPhone = normalizePhone(
    ctx?.senderPhone ?? event?.senderPhone ?? '',
  );
  const sessionGroupId = groupIdFromSessionKey(
    ctx?.sessionKey ?? event?.sessionKey,
  );
  const isGroup =
    Boolean(sessionGroupId) ||
    event?.isGroup === true ||
    conversation.includes('@g.us');
  if (isGroup) return sessionGroupId || conversation;
  // Reply to the actual DM chat JID. WhatsApp may address a DM by LID
  // (...@lid) rather than a phone JID; treating LID digits as a phone
  // creates an invalid target and the reply is silently dropped.
  if (conversation.includes('@')) return conversation;
  if (sender.includes('@')) return sender;
  if (senderPhone) return `+${senderPhone}`;
  const phone = normalizePhone(sender);
  if (phone) return `+${phone}`;
  return conversation;
}

function extractProjectPdfPath(content) {
  const match = String(content ?? '').match(
    /(?:^|\n)\s*((?:\/Users\/|companies\/)[^\n]+?\.pdf)\s*(?:\n|$)/i,
  );
  if (!match) return '';
  const raw = match[1]
    .trim()
    .replace(/^[`"'<]+|[`"'>]+$/g, '')
    .replace(/[.,;:。，、；：)）]+$/g, '');
  const candidate = path.isAbsolute(raw)
    ? raw
    : path.join(PROJECT_ROOT, raw);
  const resolved = path.resolve(candidate);
  if (!resolved.startsWith(`${PROJECT_ROOT}${path.sep}`)) {
    return '';
  }
  return fs.existsSync(resolved) ? resolved : '';
}

async function sendWhatsAppMedia({
  target,
  mediaPath,
  caption,
  accountId,
}) {
  fs.mkdirSync(OUTBOUND_MEDIA_DIR, {
    recursive: true,
    mode: 0o700,
  });
  const base = path
    .basename(mediaPath)
    .replace(/[\\/\0]+/g, '_');
  const localDir = path.join(
    OUTBOUND_MEDIA_DIR,
    `send-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  fs.mkdirSync(localDir, { recursive: true, mode: 0o700 });
  const localMediaPath = path.join(
    localDir,
    base || 'document.pdf',
  );
  fs.copyFileSync(mediaPath, localMediaPath);
  try {
    fs.chmodSync(localMediaPath, 0o600);
  } catch {
    // Best-effort permissions.
  }

  try {
    await execFileAsync(
      WA_CLI,
      [
        'message',
        'send',
        '--channel',
        'whatsapp',
        '--account',
        accountId || DEFAULT_ACCOUNT_ID,
        '--target',
        target,
        '--media',
        localMediaPath,
        '--message',
        caption,
        '--json',
      ],
      { timeout: 180_000, maxBuffer: 8 * 1024 * 1024 },
    );
    log(`media sent target=${target} file=${path.basename(localMediaPath)}`);
  } finally {
    try {
      fs.rmSync(localMediaPath, { force: true });
    } catch {
      // Best-effort cleanup.
    }
    try {
      fs.rmdirSync(localDir);
    } catch {
      // Best-effort cleanup.
    }
  }
}

async function persistGeneratedDocument({
  company,
  type,
  number,
  filePath,
}) {
  try {
    const result = await runAcc([
      'dropbox',
      'upload-service',
      '--company',
      company,
      '--type',
      type,
      '--number',
      number,
      '--file',
      filePath,
      '--json',
    ]);
    log(
      `dropbox service upload type=${type} number=${number} path=${result.path}`,
    );
    return result.path;
  } catch (error) {
    log(
      `dropbox service upload failed type=${type} number=${number}: ${errorMessage(
        error,
      )}`,
    );
    return null;
  }
}

function documentNumberFromFilename(
  filePath,
  type,
  fallback,
) {
  const base = path.basename(String(filePath ?? ''));
  if (type === 'invoice') {
    return (
      base.match(
        /INV-\d{8}-\d{3}-\d{2}|INV-\d{8}-\d{2}/i,
      )?.[0] ?? fallback
    );
  }
  if (type === 'receipt') {
    return (
      base.match(/RCT-\d{8}(?:-\d{3})?-\d{2}/i)?.[0] ??
      base.match(
        /INV-\d{8}-\d{3}-\d{2}|INV-\d{8}-\d{2}/i,
      )?.[0] ??
      fallback
    );
  }
  return fallback;
}

async function sendWhatsAppText({
  target,
  text,
  accountId,
}) {
  await execFileAsync(
    WA_CLI,
    [
      'message',
      'send',
      '--channel',
      'whatsapp',
      '--account',
      accountId || DEFAULT_ACCOUNT_ID,
      '--target',
      target,
      '--message',
      text,
      '--json',
    ],
    { timeout: 120_000, maxBuffer: 8 * 1024 * 1024 },
  );
  log(`text sent target=${target}`);
}

const uploadBatchTimers = new Map();

function formatUploadBatchCard(card) {
  const items = Array.isArray(card.items) ? card.items : [];
  const lines = [
    `📥 已收到 ${items.length} 張上傳`,
    '',
  ];
  for (const item of items) {
    const extraction = item.extraction ?? {};
    const amount =
      typeof extraction.amount_cents === 'number'
        ? money(extraction.amount_cents)
        : '-';
    const date = extraction.payment_date || '-';
    const ref = extraction.bank_reference ?? '-';
    const possibleDuplicate =
      Array.isArray(extraction.warnings) &&
      extraction.warnings.some((warning) =>
        /possible duplicate/i.test(warning),
      );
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
    const marker =
      item.status === 'duplicate'
        ? '⚠️ 重複'
        : possibleDuplicate
          ? '⚠️ 可能重複'
          : item.status === 'filed'
            ? '✅'
            : '';
    lines.push(
      `#${item.sequence_no} ${amount} ${date} ${ref}${pageMarker}${multiMarker}${expiryMarker}${marker ? ` ${marker}` : ''}`,
    );
  }
  lines.push(
    '',
    '會計:',
    '要歸檔，請輸入 /上載',
    '如唔要某張，請輸入 /唔要',
    '- /唔要 → 列出項目',
    '- /唔要 2 → 跳過第 2 張',
    '- /唔要 全部 → 跳過全部，關閉批次',
    '配對發票：/配單 7 INV-...',
    '分批：/上載 1,3 → /入數 1,3',
    'BR／文件到期日：/改 7 到期日=2027-03-31',
    '全部正確無誤，請輸入 /入數',
    '',
    '人手修正：/改 7 <金額> <日期> <參考> <付款人> <收款人>',
  );
  return lines.join('\n');
}


let uploadIntakePending = 0;
const pendingUploadBatchCards = new Map();

function queueUploadBatchCard(card) {
  pendingUploadBatchCards.set(
    `${card.accountId}:${card.groupId}:${card.batchId}`,
    card,
  );
}

function flushUploadBatchCards() {
  if (uploadIntakePending > 0) return;
  const cards = [...pendingUploadBatchCards.values()];
  pendingUploadBatchCards.clear();
  for (const card of cards) scheduleUploadBatchCard(card);
}

async function waitForUploadIntake(
  timeoutMs = 10 * 60 * 1000,
) {
  const started = Date.now();
  while (
    uploadIntakePending > 0 &&
    Date.now() - started < timeoutMs
  ) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return uploadIntakePending === 0;
}

function scheduleUploadBatchCard({
  company,
  batchId,
  groupId,
  accountId,
}) {
  const key = `${accountId}:${groupId}:${batchId}`;
  const existing = uploadBatchTimers.get(key);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(async () => {
    uploadBatchTimers.delete(key);
    try {
      const card = await runAcc([
        'upload',
        'batch',
        '--company',
        company,
        '--batch-id',
        batchId,
        '--json',
      ]);
      await sendWhatsAppText({
        target: groupId,
        text: formatUploadBatchCard(card),
        accountId,
      });
    } catch (error) {
      log(
        `upload batch card failed batch=${batchId}: ${errorMessage(
          error,
        )}`,
      );
    }
  }, 2500);
  uploadBatchTimers.set(key, timer);
}

function isPdfIntent(body) {
  const text = String(body ?? '').trim();
  if (!text || text.length > 40) return false;
  const hasSignal =
    /(?:^|\s)(?:pdf|yes|y)(?:\s|$)/i.test(text) ||
    /需要\s*pdf|要\s*pdf|出\s*pdf|給我\s*pdf|给我\s*pdf|send\s*pdf|need\s*pdf/i.test(
      text,
    );
  if (!hasSignal) return false;
  return (
    /\b(?:INV|RCT)-\d{8}-\d{2}\b/i.test(text) ||
    /\b(?:\d{12}|\d{15})\b/.test(text) ||
    text.length <= 20
  );
}

function isReceiptIntent(body) {
  const text = String(body ?? '').trim();
  if (!text || text.length > 80) return false;
  return /(?:bank\s*receipt|bank\s*transfer\s*receipt|transfer\s*receipt|過數單|入數紙|收據|receipt\s+of|payment\s+of)/i.test(
    text,
  );
}

async function handleReceiptIntent(body, companyOverride = null) {
  const company =
    companyOverride || (await currentCompanyCode());
  const ref = String(body ?? '')
    .match(/\b(INV-\d{8}-\d{3}-\d{2}|INV-\d{8}-\d{2}|RCT-\d{8}(?:-\d{3})?-\d{2}|\d{15}|\d{12})\b/i)?.[1]
    ?.toUpperCase();
  const result = await handleOcrCommand('/ocr', company);
  if (!ref || !result?.text) return result;
  if (result.text.includes(ref)) {
    return {
      text: `${result.text}\n號碼：${ref} ✅ 已匹配`,
    };
  }

  try {
    const rows = await runAcc([
      'receipt',
      'list',
      '--company',
      company,
      '--json',
    ]);
    if (!Array.isArray(rows) || !rows.length) {
      return {
        text: `${result.text}\n號碼：${ref} ⚠️ 未找到可綁定記錄`,
      };
    }
    await runAcc([
      'receipt',
      'attach',
      '--company',
      company,
      '--id',
      rows[0].id,
      '--reference',
      ref,
      '--json',
    ]);
    const updated = await handleOcrCommand('/ocr', company);
    return {
      text: `${updated?.text ?? result.text}\n號碼：${ref} ✅ 已手動綁定`,
    };
  } catch (error) {
    return {
      text: `${result.text}\n號碼：${ref} ⚠️ 綁定失敗：${errorMessage(error)}`,
    };
  }
}

function isCapabilityQuery(body) {
  const text = String(body ?? '').trim();
  if (!text || text.length > 80) return false;
  return /(你會做|你會做咩|你會做什麼|你會做乜|你能做咩|你可以做咩|識做乜|識做咩|有咩功能|有什麼功能|有咩function|what can you do|what do you do|what are you able to do)/i.test(
    text,
  );
}

async function handlePdfIntent(body, ctx, event, companyOverride = null) {
  const company = companyOverride || (await currentCompanyCode());
  const target = chatTarget(ctx, event);
  if (!target) {
    return { text: '⚠️ 搵唔到發送目標。' };
  }
  const text = String(body ?? '');
  const ref = text
    .match(/\b(INV-\d{8}-\d{3}-\d{2}|INV-\d{8}-\d{2}|RCT-\d{8}(?:-\d{3})?-\d{2}|\d{15}|\d{12})\b/i)?.[1]
    ?.toUpperCase();

  try {
    if (!ref && /(?:outpu|output)\s*pdf/i.test(text)) {
      const rows = await runAcc([
        'quote',
        'list',
        '--company',
        company,
        '--json',
      ]);
      if (!Array.isArray(rows) || !rows.length) {
        return { text: '未找到報價單。' };
      }
      const pdfStdout = await runAccText([
        'pdf',
        'quote',
        '--company',
        company,
        '--number',
        rows[0].number,
      ]);
      const pdfPath = parsePdfPath(pdfStdout, 'quote');
      if (!pdfPath) throw new Error('找唔到報價 PDF 路徑。');
      return {
        text: `已產生報價單 PDF，檔案位於：\n\nPDF: ${pdfPath}\n\n如需將檔案傳送到群組或進一步操作，請告知。`,
      };
    }

    if (ref?.startsWith('INV-')) {
      return await handleDocumentCommand(
        'invoice',
        `/invoice ${ref}`,
        ctx,
        event,
        company,
      );
    }
    if (ref?.startsWith('RCT-')) {
      return await handleDocumentCommand(
        'receipt',
        `/receipt ${ref}`,
        ctx,
        event,
        company,
      );
    }
    if (ref) {
      return await handleDocumentCommand(
        'quote',
        `/quote ${ref}`,
        ctx,
        event,
        company,
      );
    }

    const rows = await runAcc([
      'quote',
      'list',
      '--company',
      company,
      '--json',
    ]);
    if (!Array.isArray(rows) || !rows.length) {
      return { text: '未找到報價單。' };
    }
    return await handleDocumentCommand(
      'quote',
      `/quote ${rows[0].number}`,
      ctx,
      event,
      company,
    );
  } catch (error) {
    return {
      text: `PDF 發送失敗：${errorMessage(error)}`,
    };
  }
}

function isOcrCommandText(body) {
  const text = String(body ?? '')
    .replace(/^\s*\/?ocr\b/i, '')
    .trim();
  return (
    !text ||
    /^list$/i.test(text) ||
    /^rin_[A-Za-z0-9-]+$/.test(text)
  );
}

async function handleOcrCommand(body, companyOverride = null) {
  const company = companyOverride || (await currentCompanyCode());
  const text = String(body ?? '')
    .replace(/^\s*\/?ocr\b/i, '')
    .trim();

  try {
    if (text.toLowerCase() === 'list') {
      const rows = await runAcc([
        'receipt',
        'list',
        '--company',
        company,
        '--json',
      ]);
      if (!Array.isArray(rows) || !rows.length) {
        return { text: '未找到 OCR 記錄。' };
      }
      const lines = rows
        .slice(0, 10)
        .map(
          (row) =>
            `- ${row.id}  ${row.status}  ${row.original_filename ?? '-'}`,
        );
      return {
        text: `📄 最近 OCR 記錄（${rows.length}）\n${lines.join('\n')}`,
      };
    }

    let id = '';
    if (/^rin_[A-Za-z0-9-]+$/.test(text)) {
      id = text;
    } else if (text) {
      return { text: '用法：/掃描、/掃描 清單、/掃描 <rin_...>' };
    }

    if (!id) {
      const rows = await runAcc([
        'receipt',
        'list',
        '--company',
        company,
        '--json',
      ]);
      if (!Array.isArray(rows) || !rows.length) {
        return { text: '未找到 OCR 記錄。' };
      }
      id = rows[0].id;
    }

    const row = await runAcc([
      'receipt',
      'show',
      '--company',
      company,
      '--id',
      id,
      '--json',
    ]);
    const extraction = JSON.parse(row.extracted_json || '{}');
    const lines = [
      '📄 OCR 記錄',
      `狀態：${row.status}`,
      `類型：${extraction.document_type ?? '-'}`,
      `金額：${
        typeof extraction.amount_cents === 'number'
          ? money(extraction.amount_cents)
          : '-'
      }`,
      `日期：${extraction.payment_date ?? '-'}`,
      `付款人：${extraction.payer ?? '-'}`,
      `收款人：${extraction.payee ?? '-'}`,
      `發票：${extraction.invoice_number ?? '-'}`,
      `報價：${extraction.quote_number ?? '-'}`,
      `銀行參考：${extraction.bank_reference ?? '-'}`,
    ];
    if (row.payment_number) {
      lines.push(`付款：${row.payment_number}`);
    }
    return { text: lines.join('\n') };
  } catch (error) {
    return {
      text: `OCR 查詢失敗：${errorMessage(error)}`,
    };
  }
}

const {
  handleFiledCommand,
  handleFilesCommand,
  handleGetCommand,
  handleFindCommand,
  handleZipCommand,
  handleBankFileCommand,
  handleSendMeCommand,
  handleTreeCommand,
} = createFileCommands({
  runAcc,
  runAccText,
  sendWhatsAppMedia,
  chatTarget,
  currentGroupId,
  currentCompanyCode,
  log,
  errorMessage,
  money,
  DEFAULT_ACCOUNT_ID,
  PROJECT_ROOT,
});

const { parseReadCommand, handleReadCommand } =
  createReadCommands({
    runAcc,
    currentCompanyCode,
    errorMessage,
    DEFAULT_ACCOUNT_ID,
  });

async function acceptAndIssuePreview(
  reference,
  company,
  target,
  accountId,
) {
  try {
    const detail = await runAcc([
      'quote',
      'show',
      '--company',
      company,
      '--number',
      reference,
      '--json',
    ]);
    const quote = detail.quotation;
    const now = new Date();
    const today = `${now.getFullYear()}-${String(
      now.getMonth() + 1,
    ).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const lines = [
      '🧾 Invoice preview（quote 未 accept）',
      `報價：${quote.number}（v${quote.version}, ${quote.status}）`,
      `客戶：${detail.party?.name ?? '-'}`,
      `金額：${money(quote.total_cents)}`,
      `日期：${today}（今日）`,
      '⚠️ Reply YES 會先 accept 呢張 quote，然後出 invoice。',
      '動作：accept quote → 新開 invoice',
      '會 post：Dr AR / Cr Revenue（新 invoice）',
      'Reply YES to accept + post.',
    ];
    writeInvoiceState({
      quoteNumber: reference,
      company,
      target,
      accountId,
      needsAccept: true,
      plan: { action: 'accept_then_issue' },
      savedAt: Date.now(),
    });
    log(
      `invoice preview accept-then-issue quote=${reference} target=${target}`,
    );
    return { text: lines.join('\n') };
  } catch (error) {
    log(
      `accept-and-issue preview failed quote=${reference}: ${errorMessage(error)}`,
    );
    return null;
  }
}

async function handleInvoiceVersionPreview(
  reference,
  company,
  target,
  accountId,
) {
  let plan;
  try {
    plan = await runAcc([
      'invoice',
      'plan',
      '--company',
      company,
      '--quote',
      reference,
      '--json',
    ]);
  } catch (error) {
    const detail = errorMessage(error);
    if (/not accepted/i.test(detail)) {
      const acceptedPreview = await acceptAndIssuePreview(
        reference,
        company,
        target,
        accountId,
      );
      if (acceptedPreview) return acceptedPreview;
    }
    return {
      text: `搵唔到報價版本 ${reference}：${detail}`,
    };
  }

  if (plan.action === 'block') {
    if (/not accepted/i.test(String(plan.reason ?? ''))) {
      const acceptedPreview = await acceptAndIssuePreview(
        reference,
        company,
        target,
        accountId,
      );
      if (acceptedPreview) return acceptedPreview;
    }
    return {
      text: `⛔ 唔可以出 invoice：${plan.reason}`,
    };
  }

  if (plan.action === 'existing' && plan.existingInvoice) {
    try {
      const pdfStdout = await runAccText([
        'pdf',
        'invoice',
        '--company',
        company,
        '--number',
        plan.existingInvoice.number,
      ]);
      const pdfPath = parsePdfPath(pdfStdout, 'invoice');
      if (pdfPath) {
        await persistGeneratedDocument({
          company,
          type: 'invoice',
          number: plan.existingInvoice.number,
          filePath: pdfPath,
        });
        await sendWhatsAppMedia({
          target,
          mediaPath: pdfPath,
          caption: `🏢 ${company}｜發票 ${plan.existingInvoice.number}`,
          accountId,
        });
        log(
          `invoice existing=${plan.existingInvoice.number} target=${target}`,
        );
        return {};
      }
    } catch (error) {
      log(
        `invoice existing pdf failed: ${errorMessage(error)}`,
      );
    }
    return {
      text: `已有發票：${plan.existingInvoice.number}`,
    };
  }

  const now = new Date();
  const today = `${now.getFullYear()}-${String(
    now.getMonth() + 1,
  ).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const lines = [
    '🧾 Invoice preview',
    `報價：${plan.quote.number}（v${plan.quote.version}, ${plan.quote.status}）`,
    `客戶：${plan.quote.partyName}`,
    `金額：${money(plan.quote.totalCents)}`,
    `日期：${today}（今日）`,
  ];
  if (plan.existingInvoice) {
    lines.push(
      `現有 invoice：${plan.existingInvoice.number}（${plan.existingInvoice.status}，已付 ${money(plan.existingInvoice.paidCents)} / ${money(plan.existingInvoice.totalCents)}）`,
    );
  }
  if (plan.pendingPayments?.length) {
    lines.push(
      `Pending 收款：${plan.pendingPayments
        .map((payment) => payment.number ?? payment.id)
        .join(', ')}（會先 confirm）`,
    );
  }
  const actionText =
    {
      issue: '新開 invoice',
      void: 'void 舊未付 invoice，再開新 invoice',
      credit_note:
        '舊 invoice 已付：開 credit note，再開新 invoice，並用 CN 沖銷新 invoice',
      confirm_then_credit_note:
        '先 confirm pending 收款，再開 credit note + 新 invoice + 用 CN 沖銷',
    }[plan.action] ?? plan.action;
  lines.push(`動作：${actionText}`);
  lines.push('會 post：Dr AR / Cr Revenue（新 invoice）');
  lines.push('Reply YES to post.');

  writeInvoiceState({
    quoteNumber: reference,
    company,
    target,
    accountId,
    plan,
    savedAt: Date.now(),
  });
  log(
    `invoice preview quote=${reference} action=${plan.action} target=${target}`,
  );
  return { text: lines.join('\n') };
}

async function executePendingInvoice(invoiceState) {
  const company =
    invoiceState.company || (await currentCompanyCode());
  const quoteNumber = invoiceState.quoteNumber;
  try {
    if (invoiceState.needsAccept) {
      await runAccText([
        'quote',
        'accept',
        '--company',
        company,
        '--number',
        quoteNumber,
      ]);
      log(`invoice auto-accepted quote=${quoteNumber}`);
    }
    const result = await runAcc([
      'invoice',
      'issue-version',
      '--company',
      company,
      '--quote',
      quoteNumber,
      '--json',
      '--pdf',
    ]);
    clearInvoiceState();
    const invoice = result.invoice;
    if (!invoice?.number) {
      throw new Error('Invoice issued but no invoice number returned.');
    }
    if (result.pdfPath) {
      try {
        await sendWhatsAppMedia({
          target: invoiceState.target,
          mediaPath: result.pdfPath,
          caption: `🏢 ${company}｜發票 ${invoice.number}`,
          accountId: invoiceState.accountId ?? DEFAULT_ACCOUNT_ID,
        });
      } catch (error) {
        log(
          `invoice pdf send failed: ${errorMessage(error)}`,
        );
      }
      await persistGeneratedDocument({
        company,
        type: 'invoice',
        number: invoice.number,
        filePath: result.pdfPath,
      });
    }
    const lines = [
      '✅ Invoice issued',
      `- Invoice: ${invoice.number}`,
      `- Quote: ${quoteNumber}`,
      `- Total: ${money(invoice.totalCents)}`,
    ];
    if (result.voidedInvoiceNumber) {
      lines.push(`- Voided: ${result.voidedInvoiceNumber}`);
    }
    if (result.creditNoteNumber) {
      lines.push(`- Credit note: ${result.creditNoteNumber}`);
    }
    if (result.pdfError) {
      lines.push(`- PDF 未生成：${result.pdfError}`);
    }
    log(
      `invoice issued invoice=${invoice.number} quote=${quoteNumber} target=${invoiceState.target}`,
    );
    return { text: lines.join('\n') };
  } catch (error) {
    clearInvoiceState();
    log(
      `invoice issue failed quote=${quoteNumber}: ${errorMessage(error)}`,
    );
    return {
      text: `❌ 發票失敗：${errorMessage(error)}\n請打 /發票 ${quoteNumber} 重新預覽。`,
    };
  }
}

function workspaceDirectory(accountId) {
  if (process.env.LOBSTER_WORKSPACE_DIR) {
    return process.env.LOBSTER_WORKSPACE_DIR;
  }
  return path.join(BRIDGE_HOME, `workspace-${accountId || DEFAULT_ACCOUNT_ID}`);
}

function listWorkspaceNames(directory, limit = 10) {
  try {
    return fs
      .readdirSync(directory, { withFileTypes: true })
      .filter(
        (entry) =>
          !entry.name.startsWith('.') &&
          !['node_modules', '.git'].includes(entry.name),
      )
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, limit)
      .map((entry) => `${entry.name}${entry.isDirectory() ? '/' : ''}`);
  } catch {
    return [];
  }
}

function formatWorkspaceListing(accountId) {
  const root = workspaceDirectory(accountId);
  if (!fs.existsSync(root)) {
    return `搵唔到 workspace：${root}`;
  }
  const sections = [
    ['workspace 根目錄', listWorkspaceNames(root, 12)],
    [
      'media/inbound',
      listWorkspaceNames(path.join(root, 'media', 'inbound'), 10),
    ],
    ['memory', listWorkspaceNames(path.join(root, 'memory'), 10)],
    [
      'skills/accounting',
      listWorkspaceNames(
        path.join(root, 'skills', 'accounting'),
        10,
      ),
    ],
  ];
  const lines = ['呢個群組而家有以下檔案夾同檔案：', ''];
  for (const [title, names] of sections) {
    lines.push(title);
    lines.push(
      names.length
        ? names.map((name) => `• ${name}`).join('\n')
        : '• （空）',
    );
    lines.push('');
  }
  return lines.join('\n').trim();
}

function extractWorkspaceQuery(text) {
  const value = String(text ?? '');
  const quoted = value.match(/["“]([^"”]+)["”]/);
  if (quoted?.[1]) return quoted[1].trim();
  const file = value.match(
    /([\p{L}\p{N}._-]+\.(?:pdf|jpe?g|png|webp|csv|md|txt|json|xlsx?|docx?))/iu,
  );
  return file?.[1] ?? '';
}

function findWorkspaceFiles(root, query, limit = 20) {
  const results = [];
  const target = String(query ?? '').toLowerCase();
  const walk = (directory, depth) => {
    if (depth > 5 || results.length >= limit) return;
    let entries;
    try {
      entries = fs.readdirSync(directory, {
        withFileTypes: true,
      });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= limit) return;
      if (
        entry.name.startsWith('.') ||
        ['node_modules', '.git', 'credentials'].includes(
          entry.name,
        ) ||
        /token|secret|credential|\.env/i.test(entry.name)
      ) {
        continue;
      }
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(entryPath, depth + 1);
      } else if (
        !target ||
        entry.name.toLowerCase().includes(target)
      ) {
        results.push(entryPath);
      }
    }
  };
  walk(root, 0);
  return results;
}

function isWorkspaceFolderIntent(body) {
  const text = String(body ?? '').trim();
  return (
    /(?:folder|files?|資料夾|檔案夾|filing)/i.test(text) &&
    /(?:list|有咩|睇|show|what|gen|列|搵)/i.test(text)
  );
}

function isWorkspaceFileIntent(body) {
  const text = String(body ?? '').trim();
  return (
    /(?:抽|攞|拎|提取|extract|send|傳|發)/i.test(text) &&
    /(?:file|檔案|pdf|jpe?g|png|csv|md|json|txt|xlsx?|docx?)/i.test(
      text,
    )
  );
}

function isWorkspaceIntent(body) {
  const text = String(body ?? '');
  if (/^\s*\//.test(text)) return false;
  return (
    isWorkspaceFolderIntent(text) ||
    isWorkspaceFileIntent(text)
  );
}

async function handleWorkspaceIntent(body, ctx, event) {
  const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;
  const root = workspaceDirectory(accountId);
  if (!fs.existsSync(root)) {
    return { text: `搵唔到 workspace：${root}` };
  }
  if (isWorkspaceFolderIntent(body)) {
    return { text: formatWorkspaceListing(accountId) };
  }

  const query = extractWorkspaceQuery(body);
  if (!query) {
    return {
      text: `${formatWorkspaceListing(
        accountId,
      )}\n\n請講想抽出嘅檔名，例如：抽 LAC-202611240801.pdf`,
    };
  }

  const files = findWorkspaceFiles(root, query);
  if (!files.length) {
    return {
      text: `搵唔到檔案「${query}」。\n\n${formatWorkspaceListing(
        accountId,
      )}`,
    };
  }

  const target = chatTarget(ctx, event);
  const lines = [`已找到 ${files.length} 個檔案：`];
  for (const file of files.slice(0, 10)) {
    lines.push(`• ${file}`);
  }
  if (target) {
    lines.push(
      '',
      '要發送 PDF，回覆完整檔案路徑；bridge 會自動附上檔案。',
    );
  }
  return { text: lines.join('\n') };
}

const {
  handleRecurringCommand,
  startRecurringScheduler,
  recurringSubcommand,
} = createRecurringCommands({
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
});

const {
  handleRenewalCommand,
  startRenewalScheduler,
} = createRenewalCommands({
  runAcc,
  sendWhatsAppText,
  log,
  errorMessage,
  currentCompanyCode,
  chatTarget,
  DEFAULT_ACCOUNT_ID,
});

const {
  handleEducationCommand,
  handleReceiptPhoto: handleEducationReceiptPhoto,
  startEducationScheduler,
} = createEducationCommands({
  runAcc,
  sendWhatsAppMedia,
  sendWhatsAppText,
  chatTarget,
  currentCompanyCode,
  log,
  errorMessage,
  DEFAULT_ACCOUNT_ID,
});

function currentGroupId(ctx, event) {
  const sessionGroupId = groupIdFromSessionKey(
    ctx?.sessionKey ?? event?.sessionKey,
  );
  if (sessionGroupId) return sessionGroupId;
  const conversation = String(
    ctx?.conversationId ??
      event?.chatId ??
      event?.conversationId ??
      '',
  ).trim();
  return conversation.includes('@g.us') ? conversation : '';
}

function parseCompanyNameIntent(body) {
  const text = String(body ?? '').trim();
  const match = text.match(
    /^(?:\/company\s+name\s+|公司名稱\s*[:：]\s*)(.+)$/i,
  );
  if (!match) return '';
  const name = match[1].trim();
  if (!name || name.length > 120) return '';
  return name;
}

function companyCodeFromName(name, companies) {
  const ascii = String(name ?? '')
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (ascii.length >= 2 && ascii.length <= 8) return ascii;
  if (ascii.length > 8) return ascii.slice(0, 8);
  const used = new Set(
    (companies ?? []).map((company) =>
      String(company.code ?? '').toUpperCase(),
    ),
  );
  for (let index = 1; index <= 999; index += 1) {
    const candidate = `C${String(index).padStart(3, '0')}`;
    if (!used.has(candidate)) return candidate;
  }
  return `C${String(Date.now()).slice(-6)}`;
}

function companyLabel(company, fallback = '') {
  const code = String(company?.code ?? '').trim();
  const name = String(company?.legalName ?? '').trim();
  if (!code) return name || fallback;
  if (!name || code === name) return code;
  return `${code} — ${name}`;
}

async function resolveOrCreateCompanyForGroup(target) {
  const list = await runAcc(['company', 'list', '--json']);
  const companies = Array.isArray(list)
    ? list
    : Array.isArray(list?.companies)
      ? list.companies
      : [];
  const wanted = String(target ?? '').trim().toLowerCase();
  const existing = companies.find((company) => {
    const code = String(company.code ?? '').toLowerCase();
    const name = String(company.legalName ?? '').toLowerCase();
    const display = String(company.displayName ?? '').toLowerCase();
    return wanted && (wanted === code || wanted === name || wanted === display);
  });
  if (existing) {
    return { company: existing, created: false };
  }
  const code = companyCodeFromName(target, companies);
  const ensured = await runAcc([
    'company',
    'ensure',
    '--code',
    code,
    '--name',
    String(target).trim(),
    '--json',
  ]);
  return {
    company: ensured.company,
    created: Boolean(ensured.created),
  };
}

async function grantGroupCreatorPlatformAdmin({
  groupId,
  accountId,
  ctx,
  event,
  sender,
}) {
  try {
    const bound = await runAcc([
      'group',
      'resolve',
      '--group-jid',
      groupId,
      '--account',
      accountId,
      '--sender',
      sender,
      '--json',
    ]);
    if (!bound?.found || !bound.company?.code) return;
    const phone = normalizePhone(
      ctx?.senderPhone ?? event?.senderPhone ?? '',
    );
    if (!phone) {
      log(
        `group creator role skipped: no senderPhone group=${groupId}`,
      );
      return;
    }
    await runAcc([
      'user',
      'set-role',
      '--company',
      bound.company.code,
      '--phone',
      `+${phone}`,
      '--role',
      'platform_admin',
      '--json',
    ]);
    log(
      `group creator platform_admin phone=${phone} company=${bound.company.code} group=${groupId}`,
    );
    // A group-scoped role persists when the group is rebound to another
    // company; the company platform_admin above is only for this company.
    const externalId =
      normalizePhone(ctx?.senderId ?? event?.senderId ?? '') ||
      phone;
    try {
      await runAcc([
        'group',
        'role',
        'set',
        '--group-jid',
        groupId,
        '--account',
        accountId,
        '--external-id',
        externalId,
        '--phone',
        `+${phone}`,
        '--role',
        'they_admin',
        '--json',
      ]);
      log(
        `group creator group role they_admin phone=${phone} group=${groupId}`,
      );
    } catch (error) {
      log(
        `group creator group role failed group=${groupId}: ${errorMessage(
          error,
        )}`,
      );
    }
  } catch (error) {
    log(
      `group creator role grant failed group=${groupId}: ${errorMessage(
        error,
      )}`,
    );
  }
}

async function handleGroupCommand(body, ctx, event, privileged) {
  const text = String(body ?? '')
    .replace(/^\s*\/?group\b/i, '')
    .trim();
  const tokens = text.split(/\s+/).filter(Boolean);
  const action = (tokens.shift() ?? 'show').toLowerCase();
  const groupId = currentGroupId(ctx, event);
  const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;

  if (action === 'find') {
    let company = '';
    if (groupId) {
      const binding = await runAcc([
        'group',
        'resolve',
        '--group-jid',
        groupId,
        '--account',
        accountId,
        '--sender',
        resolveSenderPhone(ctx, event) || '',
        '--json',
      ]);
      company = binding.found ? binding.company.code : '';
    } else {
      company = await currentCompanyCode();
    }
    if (!company) {
      return { text: '搵唔到目前公司。' };
    }
    const result = await runAcc([
      'group',
      'find',
      '--company',
      company,
      '--account',
      accountId,
      '--json',
    ]);
    const groups = Array.isArray(result.groups)
      ? result.groups
      : [];
    return {
      text: [
        `👥 Groups — ${company}`,
        ...groups.map(
          (row) =>
            `- ${row.groupJid ?? row.group_jid ?? '-'} ${
              row.label ?? ''
            } [${row.status ?? '-'}]`,
        ),
      ].join('\n'),
    };
  }

  if (!groupId) {
    return { text: '呢個指令只可以在 WhatsApp 群組內使用。' };
  }

  if (action === 'role') {
    const sub = (tokens.shift() ?? 'list').toLowerCase();
    if (sub === 'list' || sub === 'show') {
      const rows = await runAcc([
        'group',
        'role',
        'list',
        '--group-jid',
        groupId,
        '--account',
        accountId,
        '--json',
      ]);
      if (!Array.isArray(rows) || !rows.length) {
        return {
          text: '未有群組職級；所有成員預設客戶。',
        };
      }
      return {
        text: [
          '👥 Group roles',
          ...rows.map(
            (row) =>
              `- ${formatLocalPhone(
                row.phone ?? row.externalId ?? '',
              )} — ${row.role}`,
          ),
          '',
          '冇 explicit row = client_user',
        ].join('\n'),
      };
    }
    if (sub === 'set') {
      if (!privileged) {
        return {
          text: '⛔ 只有群組管理員 / 會計 / ITE 可以設群組職級。',
        };
      }
      const phoneInput = tokens.shift() ?? '';
      const roleInput = (tokens.shift() ?? '').toLowerCase();
      const roleMap = {
        admin: 'they_admin',
        they_admin: 'they_admin',
        company_admin: 'they_admin',
        accountant: 'accountant',
        viewer: 'viewer',
        client: 'client_user',
        client_user: 'client_user',
      };
      const role = roleMap[roleInput];
      const phone = normalizeTenantPhone(phoneInput);
      if (!phone || !role) {
        return {
          text: '用法：/群組 職級 設定 <電話> <管理員|會計|檢視|客戶>\n例：/群組 職級 設定 66771933 管理員',
        };
      }
      const externalId = normalizePhone(phone);
      const result = await runAcc([
        'group',
        'role',
        'set',
        '--group-jid',
        groupId,
        '--account',
        accountId,
        '--external-id',
        externalId,
        '--phone',
        phone,
        '--role',
        role,
        '--json',
      ]);
      return {
        text: `✅ ${formatLocalPhone(phone)} → ${result.role}`,
      };
    }
    return {
      text: '用法：/群組 職級 設定 <電話> <管理員|會計|檢視|客戶> 或 /群組 職級 清單',
    };
  }

  if (action === 'bind' || action === 'build') {
    if (!privileged) {
      return { text: '⛔ 只有 會計 / ITE 可以綁定群組。' };
    }
    const parsed = parseGroupBindInput(body);
    if (!parsed.target) {
      return {
        text: '用法：/群組 綁定 <公司編號或公司名> [名稱]\n英文名有空格請用引號：/群組 綁定 "ABC Ltd"',
      };
    }
    if (parsed.target.length > 100) {
      return { text: '公司名稱太長。' };
    }
    const resolved = await resolveOrCreateCompanyForGroup(
      parsed.target,
    );
    const companyCode = resolved.company.code;
    const args = [
      'group',
      'bind',
      '--company',
      companyCode,
      '--group-jid',
      groupId,
      '--account',
      accountId,
      '--json',
    ];
    if (parsed.label) args.push('--label', parsed.label);
    const result = await runAcc(args);
    const company = result.company ?? resolved.company;
    if (resolved.created) {
      await runAcc([
        'group',
        'complete',
        '--group-jid',
        groupId,
        '--account',
        accountId,
        '--json',
      ]);
      return {
        text: `✅ 已建立並綁定公司：${companyLabel(company)}\n公司號：${company.companyNo ?? '-'}\n可以繼續出報價單、發票及收據。`,
      };
    }
    if (result.prompted) {
      return {
        text: `✅ 已綁定群組：${companyLabel(company, companyCode)}\n\n${GROUP_ONBOARDING_PROMPT}`,
      };
    }
    return {
      text: `✅ 此群組已綁定：${companyLabel(company, companyCode)}`,
    };
  }

  if (action === 'invite') {
    if (!privileged) {
      return { text: '⛔ 只有 會計 / ITE 可以設定 group invite link。' };
    }
    const url = tokens.join(' ').trim();
    if (!/^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9]+$/i.test(url)) {
      return {
        text: '用法：/群組 邀請 https://chat.whatsapp.com/...',
      };
    }
    const result = await runAcc([
      'group',
      'invite',
      '--group-jid',
      groupId,
      '--account',
      accountId,
      '--url',
      url,
      '--json',
    ]);
    return {
      text: `✅ 已設定 group invite link
${result.inviteUrl}`,
    };
  }

  if (action === 'show' || action === 'info') {
    const result = await runAcc([
      'group',
      'resolve',
      '--group-jid',
      groupId,
      '--account',
      accountId,
      '--sender',
      resolveSenderPhone(ctx, event) || '',
      '--json',
    ]);
    if (!result.found) {
      return {
        text: '此群組未綁定公司。用 /群組 綁定 <公司編號或公司名> 綁定；例如 /群組 綁定 ABC 或 /群組 綁定 "ABC Ltd"。',
      };
    }
    return {
      text: `👥 群組已綁定
- 公司：${companyLabel(result.company)}
- 公司號：${result.company.companyNo ?? '-'}
- Onboarding：${
        result.onboardingCompletedAt ? 'completed' : 'pending'
      }
- Invite link：${result.inviteUrl ?? '未設定'}`,
    };
  }

  return {
    text: '用法：/群組 綁定 <公司編號或公司名> [名稱] 或 /群組 睇',
  };
}

async function handleCompanyNameIntent(
  name,
  ctx,
  event,
  privileged,
) {
  const groupId = currentGroupId(ctx, event);
  const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;
  if (!groupId) {
    return {
      text: '公司名稱只可以在已綁定嘅群組內設定。',
    };
  }
  const binding = await runAcc([
    'group',
    'resolve',
    '--group-jid',
    groupId,
    '--account',
    accountId,
    '--sender',
    resolveSenderPhone(ctx, event) || '',
    '--json',
  ]);
  if (!binding.found) {
    return {
      text: '此群組未綁定公司，請先由 會計 / ITE 用 /群組 綁定 <公司編號或公司名> 綁定。',
    };
  }
  if (binding.onboardingCompletedAt && !privileged) {
    return {
      text: '公司名稱已設定；如需更改請聯絡 會計 / ITE admin。',
    };
  }
  const companyCode = binding.company.code;
  await runAcc([
    'company',
    'rename',
    '--code',
    companyCode,
    '--name',
    name,
    '--json',
  ]);
  await runAcc([
    'group',
    'complete',
    '--group-jid',
    groupId,
    '--account',
    accountId,
    '--json',
  ]);
  log(
    `group onboarding completed group=${groupId} company=${companyCode} name=${name.slice(0, 80)}`,
  );
  return {
    text: `✅ 公司名稱已設定：${name}\n可以繼續出報價單、發票及收據。`,
  };
}

const {
  handleUploadFileCommand,
  handleUploadConfirmCommand,
  handleUploadSkipCommand,
  handleUploadEditCommand,
  handleUploadMatchCommand,
} = createUploadCommands({
  runAcc,
  sendWhatsAppMedia,
  waitForUploadIntake,
  currentGroupId,
  money,
  formatUploadBatchCard,
  log,
  errorMessage,
  DEFAULT_ACCOUNT_ID,
});

function relativeAge(ms) {
  if (!ms || !Number.isFinite(ms)) return '-';
  const seconds = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86400)}d ago`;
}

async function getChannelHealth() {
  try {
    const { stdout } = await execFileAsync(
      WA_CLI,
      ['channels', 'status', '--json'],
      { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const data = JSON.parse(stdout);
    const wa = data.channels?.whatsapp;
    if (!wa) return { ok: false, detail: 'WhatsApp channel missing' };
    return {
      ok: Boolean(wa.connected) && wa.healthState === 'healthy',
      connected: Boolean(wa.connected),
      healthState: wa.healthState ?? '-',
      lifecycle: wa.lifecycle ?? '-',
      reconnectAttempts: wa.reconnectAttempts ?? 0,
      lastInboundAt: wa.lastInboundAt ?? null,
      lastOutboundAt: wa.lastOutboundAt ?? null,
      eventLoopDegraded: Boolean(data.eventLoop?.degraded),
      detail: `connected=${Boolean(wa.connected)} health=${wa.healthState ?? '-'} lifecycle=${wa.lifecycle ?? '-'}`,
    };
  } catch (error) {
    return {
      ok: false,
      detail: `channel status failed: ${errorMessage(error)}`,
    };
  }
}

async function handleMonitorCommand(privileged) {
  if (!privileged) {
    return { text: '⛔ 只有 會計 / ITE 可以睇 system status。' };
  }
  const [status, channel] = await Promise.all([
    runAcc(['monitor', 'status', '--json']),
    getChannelHealth(),
  ]);
  const lines = [
    '📊 System status',
    'Gateway: online',
    `WhatsApp: ${channel.ok ? 'connected / healthy' : 'DEGRADED'} — ${channel.detail}`,
    channel.ok
      ? `Last inbound: ${relativeAge(channel.lastInboundAt)} / last outbound: ${relativeAge(channel.lastOutboundAt)}`
      : 'WhatsApp 需要檢查 channels status',
    channel.eventLoopDegraded ? '⚠️ Gateway event loop degraded' : 'Gateway event loop: ok',
    `Daily:   ${status.daily.status} (${status.daily.ageHours ?? '-'}h ago)`,
    `Restore: ${status.restore.status} (${status.restore.ageDays ?? '-'}d ago)`,
    `Disk:    ${status.disk.freeGb ?? '-'} GiB free`,
    `Dropbox: ${status.dropbox.connected ? status.dropbox.rootPath : 'not connected'}`,
  ];
  for (const company of status.companies ?? []) {
    lines.push(
      `Company ${company.code}: backup ${company.backupAgeHours ?? '-'}h, pending ${company.pendingUploads}`,
    );
  }
  lines.push(`Alerts:  ${status.alerts?.count ?? 0} recorded`);
  if (status.alerts?.entries?.length) {
    lines.push('Recent alerts:');
    for (const entry of status.alerts.entries.slice(-3)) {
      lines.push(
        `- ${entry.ts} [${entry.source}] ${entry.message}`,
      );
    }
  }
  for (const check of status.checks ?? []) {
    lines.push(
      `${check.ok ? '✅' : '❌'} ${check.key}: ${check.detail}`,
    );
  }
  return { text: lines.join('\n') };
}

function formatTenantStatus(status) {
  const lines = [
    `🏢 Tenant ${status.company.code} (${status.company.companyNo ?? '-'}) — ${status.company.legalName}`,
    `Ready: ${status.ready ? '✅' : '❌'}`,
    `Group: ${status.group.bound ? status.group.groupJid : '未綁定'} / onboarding ${
      status.group.onboardingCompleted ? '完成' : '未完成'
    }`,
    `Dropbox: ${status.dropbox.connected ? status.dropbox.rootPath : '未連接'}`,
    `Backup: ${
      status.backup.ageHours === null
        ? '冇'
        : `${status.backup.ageHours} 小時前`
    }`,
    `Data: ${status.data.parties} parties / ${status.data.quotations} quotes / ${status.data.invoices} invoices / ${status.data.pendingUploads} pending uploads`,
    '',
    'Checks:',
    ...status.checks.map(
      (check) =>
        `${check.ok ? '✅' : check.required ? '❌' : '⚠️'} ${check.label}：${check.detail}`,
    ),
  ];
  if (status.nextSteps?.length) {
    lines.push('', '下一步：');
    lines.push(...status.nextSteps.map((step) => `- ${step}`));
  }
  return lines.join('\n');
}

function normalizeTenantPhone(value) {
  const digits = normalizePhone(value);
  if (!digits) return '';
  // HK numbers are commonly typed as 8 digits; store them in E.164 form.
  if (digits.length === 8) return `+852${digits}`;
  return `+${digits}`;
}

async function handleTenantCommand(
  body,
  ctx,
  event,
  companyAdmin,
  reportReader,
  commandCompany = null,
  platformAdmin = false,
) {
  const text = String(body ?? '')
    .replace(/^\s*\/?tenant\b/i, '')
    .trim();
  const tokens = text.split(/\s+/).filter(Boolean);
  const action = (tokens.shift() ?? 'status').toLowerCase();
  if (!reportReader) {
    return { text: '⛔ 你嘅 role 唔可以睇 tenant。' };
  }
  if (action === 'list') {
    const rows = await runAcc(['tenant', 'list', '--json']);
    if (!Array.isArray(rows) || !rows.length) {
      return { text: '未有 tenant。' };
    }
    return {
      text: [
        '🏢 Tenants',
        ...rows.map(
          (row) =>
            `${row.ready ? '✅' : '❌'} ${row.company.code} (${row.company.companyNo ?? '-'}) — ${row.company.legalName}`,
        ),
      ].join('\n'),
    };
  }

  const groupId = currentGroupId(ctx, event);
  let company = commandCompany;
  if (!company) {
    if (groupId) {
      const binding = await runAcc([
        'group',
        'resolve',
        '--group-jid',
        groupId,
        '--account',
        ctx?.accountId ?? DEFAULT_ACCOUNT_ID,
        '--sender',
        resolveSenderPhone(ctx, event) || '',
        '--json',
      ]);
      if (!binding.found) {
        return { text: '此群組未綁定公司。' };
      }
      company = binding.company.code;
    } else {
      company = await currentCompanyCode();
    }
  }

  if (action === 'admin') {
    // Short form: `tenant admin 98765432` → platform_admin for the current
    // company. No +852 required for 8-digit HK numbers.
    if (!platformAdmin) {
      return {
        text: '⛔ 只有 platform admin / boss 可以設 platform_admin。',
      };
    }
    const phone = normalizeTenantPhone(tokens.shift() ?? '');
    if (!phone) {
      return { text: '用法：/會計公司 設管理員 <電話號碼>' };
    }
    const result = await runAcc([
      'user',
      'set-role',
      '--company',
      company,
      '--phone',
      phone,
      '--role',
      'platform_admin',
      '--json',
    ]);
    return {
      text: `✅ ${result.phone} → ${result.role}`,
    };
  }

  if (action === 'client' || action === 'unadmin') {
    // Demote an existing company admin back to the client lane. This only
    // changes the company role; a group-scoped admin role still wins inside
    // that group unless it is changed with `group role set ... client`.
    if (!platformAdmin) {
      return {
        text: '⛔ 只有 platform admin / boss 可以 un-tenant user。',
      };
    }
    const phone = normalizeTenantPhone(tokens.shift() ?? '');
    if (!phone) {
      return {
        text: '用法：/會計公司 降為客戶 <電話號碼>\n（或 /會計公司 取消管理員 <電話號碼>）',
      };
    }
    const result = await runAcc([
      'user',
      'set-role',
      '--company',
      company,
      '--phone',
      phone,
      '--role',
      'client_user',
      '--json',
    ]);
    return {
      text: [
        `✅ ${formatLocalPhone(phone)} → client_user（company）`,
        'ℹ️ 如果佢有 group role（they_admin/we_super_admin），group 內仍然係 company_admin；',
        `要另外打：/群組 職級 設定 ${formatLocalPhone(phone)} 客戶`,
      ].join('\n'),
    };
  }

  if (action === 'invite') {
    if (!companyAdmin) {
      return { text: '⛔ 你嘅 role 唔可以 invite user。' };
    }
    const roleInput = (tokens.shift() ?? '').toLowerCase();
    const roleMap = {
      client: 'client_user',
      client_user: 'client_user',
      accountant: 'accountant',
      admin: 'company_admin',
      company_admin: 'company_admin',
      platform_admin: 'platform_admin',
      viewer: 'viewer',
    };
    const role = roleMap[roleInput];
    if (
      ['admin', 'company_admin', 'platform_admin'].includes(
        roleInput,
      ) &&
      !platformAdmin
    ) {
      return {
        text: '⛔ 只有 platform admin / boss 可以 invite company_admin / platform_admin。',
      };
    }
    const phone = normalizeTenantPhone(tokens.shift() ?? '');
    if (!role || !phone) {
      return {
        text: '用法：/會計公司 邀請 <客戶|會計|管理員|檢視|平台管理員> <電話> [名稱]',
      };
    }
    const name = tokens.join(' ').trim();
    const groupInvite = groupId
      ? await runAcc([
          'group',
          'resolve',
          '--group-jid',
          groupId,
          '--account',
          ctx?.accountId ?? DEFAULT_ACCOUNT_ID,
          '--json',
        ])
      : null;
    const inviteUrl = groupInvite?.inviteUrl ?? null;
    if (!groupId || !inviteUrl) {
      return {
        text: [
          '⚠️ 未設定 WhatsApp group invite link。',
          '請先在 group 打：',
          '/群組 邀請 https://chat.whatsapp.com/...',
          '然後再 /會計公司 邀請。',
        ].join('\n'),
      };
    }
    const invite = await runAcc([
      'user',
      'invite',
      '--company',
      company,
      '--phone',
      phone,
      '--role',
      role,
      ...(name ? ['--name', name] : []),
      '--invited-by',
      resolveSenderPhone(ctx, event) || 'admin',
      '--json',
    ]);
    let sent = false;
    try {
      await sendWhatsAppText({
        target: invite.phone_e164,
        text: [
          `你已被邀請加入 ${company} 的 WhatsApp 會計群組。`,
          `Role: ${invite.role}`,
          '',
          '點擊加入：',
          inviteUrl,
          '',
          '加入後可以直接上傳過數單圖片 / PDF，唔需要打 command。',
        ].join('\n'),
        accountId: ctx?.accountId ?? DEFAULT_ACCOUNT_ID,
      });
      sent = true;
    } catch (error) {
      log(
        `invite whatsapp send failed phone=${invite.phone_e164}: ${errorMessage(
          error,
        )}`,
      );
    }
    return {
      text: [
        '✅ Invite created',
        `- Company: ${company}`,
        `- Phone: ${invite.phone_e164}`,
        `- Role: ${invite.role}`,
        `- Expires: ${invite.expires_at}`,
        `- WhatsApp: ${sent ? 'sent' : 'not sent'}`,
        `- Group link: ${inviteUrl}`,
        '',
        '對方 click group link 加入後，直接用電話對應 invite，自動啟用 role。',
      ].join('\n'),
    };
  }

  if (action === 'role') {
    if (!companyAdmin) {
      return { text: '⛔ 你嘅 role 唔可以改 company role。' };
    }
    const sub = (tokens.shift() ?? '').toLowerCase();
    if (sub !== 'set') {
      return {
        text: '用法：/會計公司 職級 設定 <電話> <客戶|會計|檢視|管理員>',
      };
    }
    const phone = normalizeTenantPhone(tokens.shift() ?? '');
    const roleInput = (tokens.shift() ?? '').toLowerCase();
    const roleMap = {
      client: 'client_user',
      client_user: 'client_user',
      accountant: 'accountant',
      viewer: 'viewer',
      admin: 'company_admin',
      company_admin: 'company_admin',
      platform_admin: 'platform_admin',
    };
    const role = roleMap[roleInput];
    if (!phone || !role) {
      return {
        text: '用法：/會計公司 職級 設定 <電話> <客戶|會計|檢視|管理員|平台管理員>',
      };
    }
    if (
      ['company_admin', 'platform_admin'].includes(role) &&
      !platformAdmin
    ) {
      return {
        text: '⛔ 只有 platform admin / boss 可以設 company_admin / platform_admin。',
      };
    }
    const result = await runAcc([
      'user',
      'set-role',
      '--company',
      company,
      '--phone',
      phone,
      '--role',
      role,
      '--json',
    ]);
    return {
      text: `✅ ${result.phone} → ${result.role}`,
    };
  }

  if (action === 'invites') {
    if (!companyAdmin) {
      return { text: '⛔ 你嘅 role 唔可以睇 invite。' };
    }
    const rows = await runAcc([
      'user',
      'invites',
      '--company',
      company,
      '--json',
    ]);
    if (!Array.isArray(rows) || !rows.length) {
      return { text: '未有 invite。' };
    }
    return {
      text: [
        `🔑 Invites — ${company}`,
        ...rows.map(
          (row) =>
            `${row.token}  ${row.phone_e164}  ${row.role}  ${row.status}`,
        ),
      ].join('\n'),
    };
  }

  const status = await runAcc([
    'tenant',
    'status',
    '--company',
    company,
    '--json',
  ]);
  return { text: formatTenantStatus(status) };
}

async function handleAcceptInvite(body, ctx, event) {
  const code = String(body ?? '')
    .replace(/^\s*\/?accept\b/i, '')
    .trim();
  if (!code) {
    return { text: '用法：/接受 <邀請碼>' };
  }
  const sender = resolveSenderPhone(ctx, event);
  if (!sender) {
    return { text: '搵唔到 sender phone，請喺 WhatsApp 再試。' };
  }
  try {
    const result = await runAcc([
      'user',
      'accept',
      '--code',
      code,
      '--phone',
      `+${sender}`,
      '--json',
    ]);
    return {
      text: `✅ 已加入 ${result.company.code}，role：${result.invite.role}`,
    };
  } catch (error) {
    return {
      text: `❌ Invite 失敗：${errorMessage(error)}`,
    };
  }
}

function isRecognizedNoSlashCommand(body) {
  const parsed = parseCommand(body);
  if (!parsed) return false;
  const verb = DOC_VERB_ALIASES.get(parsed.verb) ?? parsed.verb;
  if (verb === 'quote' || verb === 'invoice' || verb === 'receipt') {
    return true;
  }
  if (verb === 'ocr') return isOcrCommandText(body);
  if (
    ['files', 'bankfile', 'get', 'find', 'zip'].includes(verb)
  ) {
    return true;
  }
  return (
    ADMIN_COMMANDS.has(verb) ||
    RECOGNIZED_COMMANDS.has(verb)
  );
}

async function resolveCompanyRole(
  companyCode,
  sender,
  groupId,
  accountId,
  privileged,
) {
  if (!companyCode || !sender) return null;
  try {
    const accepted = await runAcc([
      'user',
      'accept-pending',
      '--company',
      companyCode,
      '--phone',
      sender,
      '--json',
    ]);
    if (accepted?.invite) {
      log(
        `auto accepted invite company=${companyCode} phone=${sender} role=${accepted.invite.role}`,
      );
    }
  } catch (error) {
    log(
      `accept pending failed company=${companyCode}: ${errorMessage(error)}`,
    );
  }
  try {
    const args = [
      'user',
      'resolve',
      '--company',
      companyCode,
      '--phone',
      sender,
      '--account',
      accountId,
      '--json',
    ];
    if (groupId) args.push('--group-jid', groupId);
    if (privileged) args.push('--legacy-admin');
    const result = await runAcc(args);
    return result.role ?? null;
  } catch (error) {
    log(
      `user resolve failed company=${companyCode}: ${errorMessage(error)}`,
    );
    return null;
  }
}

async function auditAuthorizationDenied(
  companyCode,
  sender,
  groupId,
  accountId,
  action,
) {
  if (!companyCode || !sender) return;
  try {
    const args = [
      'user',
      'check',
      '--company',
      companyCode,
      '--phone',
      sender,
      '--account',
      accountId,
      '--action',
      action,
      '--json',
    ];
    if (groupId) args.push('--group-jid', groupId);
    await runAcc(args);
  } catch {
    // Audit must not block the denial response.
  }
}

async function resolveGroupActor(ctx, event) {
  const groupId = currentGroupId(ctx, event);
  if (!groupId) {
    return {
      isGroup: false,
      found: false,
      groupId: '',
      company: null,
      role: null,
    };
  }
  const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;
  const sender = resolveSenderPhone(ctx, event);
  try {
    const binding = await runAcc([
      'group',
      'resolve',
      '--group-jid',
      groupId,
      '--account',
      accountId,
      '--sender',
      sender || '',
      '--json',
    ]);
    return {
      isGroup: true,
      found: Boolean(binding.found),
      groupId,
      company: binding.found ? binding.company.code : null,
      companyName: binding.found
        ? (binding.company.displayName ??
          binding.company.legalName ??
          binding.company.code)
        : null,
      customerName: binding.found
        ? (binding.customerName ?? null)
        : null,
      role: binding.role ?? 'client_user',
    };
  } catch (error) {
    log(`group resolve failed group=${groupId}: ${errorMessage(error)}`);
    return {
      isGroup: true,
      found: false,
      groupId,
      company: null,
      customerName: null,
      role: null,
    };
  }
}

function isGroupAdmin(actor, privileged) {
  return Boolean(
    privileged ||
      (actor?.found &&
        ['they_admin', 'we_super_admin'].includes(actor.role)),
  );
}

async function groupAdminCompany(ctx, event, privileged) {
  const actor = await resolveGroupActor(ctx, event);
  if (!actor.isGroup) {
    return { ok: true, company: null, actor };
  }
  if (!actor.found) {
    return {
      ok: false,
      text: '此群組未綁定公司，請先由 會計 / ITE 用 /群組 綁定 <公司編號或公司名> 綁定。',
      actor,
    };
  }
  if (!isGroupAdmin(actor, privileged)) {
    return {
      ok: false,
      text: '⛔ 只有 會計 / ITE 可以執行呢個指令。',
      actor,
    };
  }
  return { ok: true, company: actor.company, actor };
}

async function resolveCustomerReference(company, value) {
  const raw = String(value ?? '').trim();
  const partyNo = partyNumberReference(raw);
  if (!partyNo) return { name: raw };
  try {
    const result = await runAcc([
      'party',
      'list',
      '--company',
      company,
      '--json',
    ]);
    const rows = Array.isArray(result.parties) ? result.parties : [];
    const party = rows.find(
      (row) => String(row.partyNo ?? '') === partyNo,
    );
    if (!party?.name) {
      return {
        error: `搵唔到客戶號碼 ${partyNo}；用 /公司 清單 睇可用號碼。`,
      };
    }
    return { name: party.name, partyNo };
  } catch (error) {
    return {
      error: `查客戶號碼失敗：${errorMessage(error)}`,
    };
  }
}

async function rememberDocumentCustomerForContext({
  company,
  ctx,
  event,
  customer,
  explicit,
}) {
  if (!explicit || !customer) return;
  const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;
  const groupId = currentGroupId(ctx, event);
  if (groupId) {
    try {
      await runAcc([
        'group',
        'bind',
        '--company',
        company,
        '--group-jid',
        groupId,
        '--account',
        accountId,
        '--customer',
        customer,
        '--json',
      ]);
      log(
        `group customer default=${customer} group=${groupId}`,
      );
    } catch (error) {
      log(
        `group customer default failed customer=${customer} group=${groupId}: ${errorMessage(
          error,
        )}`,
      );
    }
    return;
  }
  const target = chatTarget(ctx, event);
  if (target) {
    rememberDocumentCustomer(target, customer);
    log(`dm customer default=${customer} target=${target}`);
  }
}

async function handleDocumentCommand(
  verb,
  body,
  ctx,
  event,
  companyOverride = null,
  groupCustomer = '',
) {
  const company = companyOverride || (await currentCompanyCode());
  const target = chatTarget(ctx, event);
  if (!target) {
    return { text: '⚠️ 搵唔到發送目標，請喺 WhatsApp 再試。' };
  }
  const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;
  const groupId = currentGroupId(ctx, event);
  const defaultCustomer =
    groupCustomer ||
    (groupId ? '' : documentCustomerDefault(target));
  let documentNumber = '';

  try {
    if (verb === 'quote') {
      const acceptMatch = String(body ?? '').match(
        /^\s*\/?(?:quotations|quotes|quotation|quote|報價單|報價)\s+accept\s+(\d{12}|\d{15})\s*$/i,
      );
      if (acceptMatch) {
        const quoteNumber = acceptMatch[1];
        try {
          await runAccText([
            'quote',
            'accept',
            '--company',
            company,
            '--number',
            quoteNumber,
          ]);
          log(`quote accepted number=${quoteNumber}`);
          return {
            text: `✅ 已接受報價單 ${quoteNumber}\n而家可以打 /發票 ${quoteNumber}`,
          };
        } catch (error) {
          return {
            text: `❌ 接受報價單失敗：${errorMessage(error)}`,
          };
        }
      }

      const invoiceConvert = String(body ?? '').match(
        /^\s*\/?(?:quotations|quotes|quotation|quote|報價單|報價)\s+(INV-\d{8}(?:-\d{3})?-\d{2})\s*$/i,
      );
      if (invoiceConvert) {
        const invoiceNumber = invoiceConvert[1].toUpperCase();
        let detail;
        try {
          detail = await runAcc([
            'invoice',
            'show',
            '--company',
            company,
            '--number',
            invoiceNumber,
            '--json',
          ]);
        } catch (error) {
          return { text: `搵唔到發票：${invoiceNumber}` };
        }
        const party = detail?.party;
        const items = Array.isArray(detail?.items)
          ? detail.items
          : [];
        if (!party?.name || !items.length) {
          return {
            text: `發票 ${invoiceNumber} 冇客戶或項目，唔可以轉換。`,
          };
        }
        const quoteArgs = [
          'quote',
          'new',
          '--company',
          company,
          '--customer',
          party.name,
          '--date',
          new Date().toISOString().slice(0, 10),
        ];
        for (const item of items) {
          const description = String(
            item.description ?? 'Service',
          ).replace(/\|/g, '/');
          const price = (
            Number(item.unit_price_cents ?? 0) / 100
          ).toFixed(2);
          const account = item.account_code
            ? `|${item.account_code}`
            : '';
          quoteArgs.push(
            '--item',
            `${description}|${item.qty}|${price}${account}`,
          );
        }
        quoteArgs.push(
          '--notes',
          `由發票 ${invoiceNumber} 轉換`,
        );
        const quoteOut = await runAccText(quoteArgs);
        const quoteNumber = parseQuoteNumber(quoteOut);
        if (!quoteNumber) {
          throw new Error('建立報價後找唔到報價編號。');
        }
        documentNumber = quoteNumber;
        const pdfOut = await runAccText([
          'pdf',
          'quote',
          '--company',
          company,
          '--number',
          quoteNumber,
        ]);
        const pdfPath = parsePdfPath(pdfOut, 'quote');
        if (!pdfPath) throw new Error('找唔到報價 PDF 路徑。');
        await persistGeneratedDocument({
          company,
          type: 'quotation',
          number: quoteNumber,
          filePath: pdfPath,
        });
        await sendWhatsAppMedia({
          target,
          mediaPath: pdfPath,
          caption: `🏢 ${company}｜報價單 ${quoteNumber}`,
          accountId,
        });
        log(
          `quote converted from invoice=${invoiceNumber} quote=${quoteNumber} target=${target}`,
        );
        return {
          text: `✅ 已由發票 ${invoiceNumber} 建立報價 ${quoteNumber}`,
        };
      }
      const atRequest = parseAtItemMessage(body, {
        groupCustomer: defaultCustomer,
      });
      const request =
        atRequest ??
        (groupCustomer
          ? parseGroupQuoteMessage(body, groupCustomer)
          : parseQuoteMessage(body));
      if (request.error) return { text: request.error };

      let quoteNumber = request.quoteNumber ?? '';
      let createdCustomer = '';
      let customerExplicit = Boolean(atRequest?.customerExplicit);
      if (!quoteNumber) {
        const customerResult = await resolveCustomerReference(
          company,
          request.customer || defaultCustomer,
        );
        if (customerResult.error) {
          return { text: customerResult.error };
        }
        const customer = customerResult.name;
        createdCustomer = customer;
        if (!atRequest && !groupCustomer && request.customer) {
          customerExplicit = true;
        }
        const args = [
          'quote',
          'new',
          '--company',
          company,
          '--customer',
          customer,
          '--date',
          request.date,
        ];
        for (const item of request.items) {
          args.push('--item', item);
        }
        if (request.validUntil) {
          args.push('--valid-until', request.validUntil);
        }
        if (request.notes) {
          args.push('--notes', request.notes);
        }
        if (request.discount) {
          args.push('--discount', request.discount);
        }
        const stdout = await runAccText(args);
        quoteNumber = parseQuoteNumber(stdout);
        if (!quoteNumber) {
          throw new Error('建立報價後找唔到報價編號。');
        }
      }
      documentNumber = quoteNumber;

      const pdfStdout = await runAccText([
        'pdf',
        'quote',
        '--company',
        company,
        '--number',
        quoteNumber,
      ]);
      const pdfPath = parsePdfPath(pdfStdout, 'quote');
      if (!pdfPath) throw new Error('找唔到報價 PDF 路徑。');
      await persistGeneratedDocument({
        company,
        type: 'quotation',
        number: quoteNumber,
        filePath: pdfPath,
      });
      await sendWhatsAppMedia({
        target,
        mediaPath: pdfPath,
        caption: `🏢 ${company}｜報價單 ${quoteNumber}`,
        accountId,
      });
      log(`document quote=${quoteNumber} target=${target}`);
      if (customerExplicit && createdCustomer) {
        await rememberDocumentCustomerForContext({
          company,
          ctx,
          event,
          customer: createdCustomer,
          explicit: true,
        });
      }
      return {};
    }

    if (verb === 'invoice') {
      const atRequest = parseAtItemMessage(body, {
        groupCustomer: defaultCustomer,
      });
      if (atRequest) {
        if (atRequest.error) return { text: atRequest.error };
        const customerResult = await resolveCustomerReference(
          company,
          atRequest.customer || defaultCustomer,
        );
        if (customerResult.error) {
          return { text: customerResult.error };
        }
        const quoteArgs = [
          'quote',
          'new',
          '--company',
          company,
          '--customer',
          customerResult.name,
          '--date',
          atRequest.date,
        ];
        for (const item of atRequest.items) {
          quoteArgs.push('--item', item);
        }
        if (atRequest.notes) {
          quoteArgs.push('--notes', atRequest.notes);
        }
        const quoteOut = await runAccText(quoteArgs);
        const quoteNumber = parseQuoteNumber(quoteOut);
        if (!quoteNumber) {
          throw new Error('建立報價後找唔到報價編號。');
        }
        await runAccText([
          'quote',
          'accept',
          '--company',
          company,
          '--number',
          quoteNumber,
        ]);
        const issued = await runAcc([
          'invoice',
          'issue',
          '--company',
          company,
          '--quote',
          quoteNumber,
          '--date',
          atRequest.date,
          '--json',
        ]);
        const invoiceNumber = issued?.invoice?.number ?? '';
        if (!invoiceNumber) {
          throw new Error('出 invoice 後找唔到發票編號。');
        }
        documentNumber = invoiceNumber;
        const pdfOut = await runAccText([
          'pdf',
          'invoice',
          '--company',
          company,
          '--number',
          invoiceNumber,
        ]);
        const pdfPath = parsePdfPath(pdfOut, 'invoice');
        if (!pdfPath) throw new Error('找唔到發票 PDF 路徑。');
        await persistGeneratedDocument({
          company,
          type: 'invoice',
          number: invoiceNumber,
          filePath: pdfPath,
        });
        await sendWhatsAppMedia({
          target,
          mediaPath: pdfPath,
          caption: `🏢 ${company}｜發票 ${invoiceNumber}`,
          accountId,
        });
        log(
          `invoice from items quote=${quoteNumber} invoice=${invoiceNumber} target=${target}`,
        );
        if (atRequest.customerExplicit) {
          await rememberDocumentCustomerForContext({
            company,
            ctx,
            event,
            customer: customerResult.name,
            explicit: true,
          });
        }
        return {
          text: `✅ 已出 invoice ${invoiceNumber}（quote ${quoteNumber}）`,
        };
      }
      const reference = parseDocumentReference('invoice', body);
      if (!reference) {
        return {
          text: '用法：/發票 <發票號 | 日期號 | 報價號>',
        };
      }
      documentNumber = reference;
      if (/^\d{12}$|^\d{15}$/.test(reference)) {
        return handleInvoiceVersionPreview(
          reference,
          company,
          target,
          accountId,
        );
      }
      const invoiceLookup = documentLookupPlan({
        verb: 'invoice',
        reference,
        company,
      });
      if (isDocumentPrefixMismatch(invoiceLookup)) {
        return {
          text: `⛔ 呢度綁定嘅公司係 ${company}，只可以攞 ${company} 嘅單據。`,
        };
      }
      for (const lookupCompany of invoiceLookup.companies) {
        const attempts = [
          {
            kind: 'invoice',
            args: [
              'pdf',
              'invoice',
              '--company',
              lookupCompany,
              '--number',
              invoiceLookup.number,
            ],
            caption: `🏢 ${lookupCompany}｜發票 ${invoiceLookup.number}`,
          },
          {
            kind: 'quote',
            args: [
              'pdf',
              'quote',
              '--company',
              lookupCompany,
              '--number',
              invoiceLookup.number,
            ],
            caption: `🏢 ${lookupCompany}｜報價單 ${invoiceLookup.number}（未有發票）`,
          },
        ];
        for (const attempt of attempts) {
          try {
            const pdfStdout = await runAccText(attempt.args);
            const pdfPath = parsePdfPath(pdfStdout, attempt.kind);
            if (!pdfPath) continue;
            const storedType =
              attempt.kind === 'invoice' ? 'invoice' : 'quotation';
            await persistGeneratedDocument({
              company: lookupCompany,
              type: storedType,
              number: documentNumberFromFilename(
                pdfPath,
                storedType,
                invoiceLookup.number,
              ),
              filePath: pdfPath,
            });
            await sendWhatsAppMedia({
              target,
              mediaPath: pdfPath,
              caption: attempt.caption,
              accountId,
            });
            log(
              `document ${attempt.kind}=${reference} company=${lookupCompany} target=${target}`,
            );
            return {};
          } catch (error) {
            log(
              `document ${attempt.kind} ${reference} company=${lookupCompany} failed: ${errorMessage(error)}`,
            );
          }
        }
      }
      return { text: `搵唔到發票或報價：${reference}` };
    }

    if (verb === 'receipt') {
      const atRequest = parseAtItemMessage(body, {
        groupCustomer: defaultCustomer,
      });
      if (atRequest) {
        if (atRequest.error) return { text: atRequest.error };
        // TEST ENV: standalone receipt from items (PDF only).
        // PRODUCTION: implement payment record/confirm first, then switch
        // LOBSTER_RECEIPT_MODE to 'payment'.
        if (RECEIPT_MODE !== 'standalone') {
          return {
            text:
              '收據入帳模式未啟用；請用 /收據 RCT-... 或等會計入數。',
          };
        }
        if (!atRequest.customer) {
          return {
            text: '請提供客戶名，例如：receipt Acompany serverA 1@1000',
          };
        }
        const args = [
          'pdf',
          'standalone-receipt',
          '--company',
          company,
          '--party',
          atRequest.customer,
          '--date',
          atRequest.date,
        ];
        for (const item of atRequest.items) {
          args.push('--item', item);
        }
        if (atRequest.notes) {
          args.push('--notes', atRequest.notes);
        }
        args.push('--json');
        const result = await runAcc(args);
        if (!result?.pdfPath) {
          throw new Error('找唔到收據 PDF 路徑。');
        }
        const receiptNumber = result.receiptNumber ?? '';
        await persistGeneratedDocument({
          company,
          type: 'receipt',
          number: receiptNumber,
          filePath: result.pdfPath,
        });
        await sendWhatsAppMedia({
          target,
          mediaPath: result.pdfPath,
          caption: `🏢 ${company}｜收據 ${receiptNumber}`,
          accountId,
        });
        log(
          `standalone receipt from items=${receiptNumber} target=${target}`,
        );
        return {};
      }
      const reference = parseDocumentReference('receipt', body);
      if (!reference) {
        return {
          text: '用法：/收據 <收據號 | 發票號 | 報價號>',
        };
      }
      documentNumber = reference;
      const receiptLookup = documentLookupPlan({
        verb: 'receipt',
        reference,
        company,
      });
      if (isDocumentPrefixMismatch(receiptLookup)) {
        return {
          text: `⛔ 呢度綁定嘅公司係 ${company}，只可以攞 ${company} 嘅單據。`,
        };
      }
      // TEST MODE B: standalone receipt from an invoice, without posting a
      // payment. An existing receipt number still takes the lookup path.
      // PRODUCTION TODO: when RECEIPT_MODE=payment, record + post a payment
      // for this invoice here, then send the real receipt PDF.
      if (RECEIPT_MODE === 'standalone') {
        try {
          const standalone = await runAcc([
            'pdf',
            'receipt',
            '--company',
            company,
            '--invoice',
            reference,
            '--json',
          ]);
          const receiptNumber =
            standalone?.receiptNumber ?? '';
          const pdfPath = standalone?.pdfPath ?? '';
          if (pdfPath && receiptNumber) {
            await persistGeneratedDocument({
              company,
              type: 'receipt',
              number: receiptNumber,
              filePath: pdfPath,
            });
            await sendWhatsAppMedia({
              target,
              mediaPath: pdfPath,
              caption: `🏢 ${company}｜收據 ${receiptNumber}（發票 ${reference}）`,
              accountId,
            });
            log(
              `standalone receipt=${receiptNumber} invoice=${reference} target=${target}`,
            );
            return {};
          }
        } catch (error) {
          log(
            `standalone receipt ${reference} skipped: ${errorMessage(
              error,
            )}`,
          );
        }
      }
      // TEST MODE B: standalone receipt from a quotation that has no invoice
      // yet. This is what /receipt <quote-number> should use instead of
      // falling back to the quotation PDF.
      if (RECEIPT_MODE === 'standalone') {
        try {
          const quoteReceipt = await runAcc([
            'pdf',
            'receipt',
            '--company',
            company,
            '--quote',
            reference,
            '--json',
          ]);
          const receiptNumber =
            quoteReceipt?.receiptNumber ?? '';
          const pdfPath = quoteReceipt?.pdfPath ?? '';
          if (pdfPath && receiptNumber) {
            await persistGeneratedDocument({
              company,
              type: 'receipt',
              number: receiptNumber,
              filePath: pdfPath,
            });
            await sendWhatsAppMedia({
              target,
              mediaPath: pdfPath,
              caption: `🏢 ${company}｜收據 ${receiptNumber}（報價 ${reference}）`,
              accountId,
            });
            log(
              `standalone quote receipt=${receiptNumber} quote=${reference} target=${target}`,
            );
            return {};
          }
        } catch (error) {
          log(
            `standalone quote receipt ${reference} skipped: ${errorMessage(
              error,
            )}`,
          );
        }
      }
      for (const lookupCompany of receiptLookup.companies) {
        const attempts = [
          {
            kind: 'receipt',
            args: [
              'pdf',
              'receipt',
              '--company',
              lookupCompany,
              '--number',
              receiptLookup.number,
            ],
            caption: `🏢 ${lookupCompany}｜收據 ${receiptLookup.number}`,
          },
          {
            kind: 'invoice',
            args: [
              'pdf',
              'invoice',
              '--company',
              lookupCompany,
              '--number',
              receiptLookup.number,
            ],
            caption: `🏢 ${lookupCompany}｜發票 ${receiptLookup.number}（未找到收據）`,
          },
          {
            kind: 'quote',
            args: [
              'pdf',
              'quote',
              '--company',
              lookupCompany,
              '--number',
              receiptLookup.number,
            ],
            caption: `🏢 ${lookupCompany}｜報價單 ${receiptLookup.number}（未找到收據）`,
          },
        ];
        for (const attempt of attempts) {
          try {
            const pdfStdout = await runAccText(attempt.args);
            const pdfPath = parsePdfPath(pdfStdout, attempt.kind);
            if (!pdfPath) continue;
            const storedType =
              attempt.kind === 'invoice'
                ? 'invoice'
                : attempt.kind === 'receipt'
                  ? 'receipt'
                  : 'quotation';
            await persistGeneratedDocument({
              company: lookupCompany,
              type: storedType,
              number: documentNumberFromFilename(
                pdfPath,
                storedType,
                receiptLookup.number,
              ),
              filePath: pdfPath,
            });
            await sendWhatsAppMedia({
              target,
              mediaPath: pdfPath,
              caption: attempt.caption,
              accountId,
            });
            log(
              `document ${attempt.kind}=${reference} company=${lookupCompany} target=${target}`,
            );
            return {};
          } catch (error) {
            log(
              `document ${attempt.kind} ${reference} company=${lookupCompany} failed: ${errorMessage(error)}`,
            );
          }
        }
      }
      return {
        text: `搵唔到收據、發票或報價：${reference}`,
      };
    }

    return { text: '未知單據指令。' };
  } catch (error) {
    log(`document command error: ${errorMessage(error)}`);
    const suffix = documentNumber ? `（${documentNumber}）` : '';
    return {
      text: `單據生成失敗${suffix}：${errorMessage(error)}`,
    };
  }
}

async function sendReminderMessage(reminder) {
  const target = String(reminder?.target ?? '').trim();
  const text = String(reminder?.text ?? '').trim();
  if (!target || !text) {
    log(`reminder send skipped id=${reminder?.id ?? '-'} target=${target || '-'}`);
    return false;
  }
  try {
    await execFileAsync(
      WA_CLI,
      [
        'message',
        'send',
        '--channel',
        reminder.channel ?? 'whatsapp',
        '--account',
        reminder.accountId ?? DEFAULT_ACCOUNT_ID,
        '--target',
        target,
        '--message',
        text,
        '--json',
      ],
      { timeout: 120_000, maxBuffer: 8 * 1024 * 1024 },
    );
    log(`reminder sent id=${reminder.id ?? '-'} target=${target}`);
    return true;
  } catch (error) {
    log(
      `reminder send error id=${reminder.id ?? '-'} target=${target}: ${errorMessage(error).slice(0, 300)}`,
    );
    return false;
  }
}

async function handleCommandText(body, ctx, event, options = {}) {
  body = normalizeCommandText(body);
  const parsed = parseCommand(body);
  if (!parsed) return null;

  const reminderCtx = reminderContext(ctx, event);
  if (
    !parsed.explicit &&
    /(提醒我|提我|remind me)/i.test(body)
  ) {
    if (!reminderCtx.target) {
      return { text: '⚠️ 搵唔到提醒發送目標，請喺 WhatsApp 再試。' };
    }
    const cleaned = String(body)
      .replace(/提醒我|提我|remind me/gi, '')
      .trim();
    return {
      text: handleRemind(cleaned, reminderCtx),
    };
  }

  if (parsed.verb === 'help') {
    const helpArg = String(body ?? '')
      .replace(/^\s*\/?help\b/i, '')
      .trim()
      .toLowerCase();
    return {
      text: ['detail', 'all', 'full'].includes(helpArg)
        ? helpText()
        : basicHelpText(),
    };
  }
  if (parsed.verb === 'myid') {
    return { text: myIdReply(ctx, event) };
  }
  if (parsed.verb === 'remind') {
    if (!reminderCtx.target) {
      return { text: '⚠️ 搵唔到提醒發送目標，請喺 WhatsApp 再試。' };
    }
    return {
      text: handleRemind(parsed.args.join(' '), reminderCtx),
    };
  }
  if (parsed.verb === 'company') {
    const sub = parsed.args[0];
    const known = [
      'list',
      'current',
      'customers',
      'tenants',
      'help',
    ];
    if (
      !sub ||
      known.includes(sub.toLowerCase()) ||
      (parsed.explicit
        ? COMPANY_CODE_RE.test(sub.toUpperCase())
        : COMPANY_CODE_RE.test(sub))
    ) {
      return handleCompanyCommand(parsed.args, ctx, {
        explicit: parsed.explicit,
        companyAdmin: options.companyAdmin,
        reportReader: options.reportReader,
        company: options.company,
        isGroup: options.isGroup,
        groupId: options.groupId,
      });
    }
    return null;
  }
  if (parsed.verb === 'acc') {
    const sub = parsed.args[0]?.toLowerCase();
    if (!sub || sub === 'help') return { text: helpText() };
    if (sub === 'company') {
      return handleCompanyCommand(parsed.args.slice(1), ctx, {
        explicit: true,
        companyAdmin: options.companyAdmin,
        reportReader: options.reportReader,
        company: options.company,
        isGroup: options.isGroup,
        groupId: options.groupId,
      });
    }
  }
  return null;
}

async function currentCompanyCode() {
  const now = Date.now();
  if (activeCompanyCache.code && now - activeCompanyCache.at < 10_000) {
    return activeCompanyCache.code;
  }
  try {
    const result = await runAcc(['company', 'current', '--json']);
    const code = result?.company?.code ?? result?.activeCode;
    if (code) {
      activeCompanyCache = { code, at: now };
      return code;
    }
  } catch (error) {
    log(
      `company current error: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  return DEFAULT_COMPANY;
}

export default definePluginEntry({
  id: 'accounting-receipt',
  name: 'Accounting Commands and Receipt Hook',
  description:
    'WhatsApp accounting commands (company, bank, help), reminders, access control, and receipt image/YES handling for Lobster Accounting.',
  register(api) {
    try {
      ensureAccessFile(ACCESS_FILE, OWNER_PHONE);
    } catch (error) {
      log(`access init error: ${errorMessage(error)}`);
    }
    if (stopReminders) stopReminders();
    try {
      stopReminders = startReminderScheduler({
        file: REMINDERS_FILE,
        sendMessage: sendReminderMessage,
        log,
        intervalMs: 30_000,
      });
    } catch (error) {
      log(`reminder init error: ${errorMessage(error)}`);
    }
    try {
      startRecurringScheduler();
      startRenewalScheduler();
      startEducationScheduler();
    } catch (error) {
      log(`recurring init error: ${errorMessage(error)}`);
    }

    api.on('inbound_claim', async (event) => {
      rememberInboundMedia(event);
      return { handled: false };
    });

    api.on('message_received', async (event) => {
      rememberInboundMedia(event);
    });

    api.on(
      'before_dispatch',
      async (event, ctx) => {
        if (!isWhatsAppCommand(ctx, event)) return;
        const body = String(event?.content ?? event?.body ?? '');
        const commandBody = normalizeCommandText(
          stripLeadingMentions(body),
        );
        const explicit = commandBody.startsWith('/');
        const receiptState = readState();
        const receiptTarget = chatTarget(ctx, event);
        const pendingReceipt =
          receiptState?.status === 'pending' &&
          receiptState.target === receiptTarget &&
          typeof receiptState.savedAt === 'number' &&
          Date.now() - receiptState.savedAt <= MAX_STATE_AGE_MS;
        const goodsState = readGoodsState();
        const goodsPending = Boolean(
          goodsState &&
            goodsState.target === receiptTarget &&
            typeof goodsState.savedAt === 'number' &&
            Date.now() - goodsState.savedAt <= MAX_STATE_AGE_MS &&
            ['awaiting_yes', 'awaiting_supplier'].includes(
              goodsState.stage,
            ),
        );
        const yesWithIngest =
          /^\s*yes\s+rin_[A-Za-z0-9-]+\s*$/i.test(commandBody);
        const yesPending =
          yesWithIngest ||
          (/^\s*yes\s*$/i.test(commandBody) && pendingReceipt);
        const pdfIntent =
          !explicit && isPdfIntent(commandBody);
        const receiptIntent =
          !explicit && isReceiptIntent(commandBody);
        const capabilityQuery = isCapabilityQuery(commandBody);
        const companyNameIntent =
          parseCompanyNameIntent(commandBody);
        const noSlashCommand =
          !explicit && isRecognizedNoSlashCommand(commandBody);
        const workspaceIntent =
          !explicit && isWorkspaceIntent(commandBody);
        const mediaEvent = eventHasUploadMedia(ctx, event);
        const inboundImage = mediaEvent;
        if (!explicit) {
          log(
            `inbound non-slash body=${body.slice(0, 80)} keys=${Object.keys(event ?? {}).join(',')} mediaType=${event?.mediaType ?? '-'} mime=${event?.media?.mimeType ?? '-'} cleaned=${String(event?.cleanedBody ?? '').slice(0, 80)} inbound=${inboundImage}`,
          );
        }
        if (
          !explicit &&
          !inboundImage &&
          !yesPending &&
          !goodsPending &&
          !noSlashCommand &&
          !workspaceIntent &&
          !companyNameIntent &&
          !pdfIntent &&
          !receiptIntent &&
          !capabilityQuery
        ) {
          return { handled: true };
        }
        try {
          const access = loadAccess(ACCESS_FILE, OWNER_PHONE);
          const sender = resolveSenderPhone(ctx, event);
          const sessionGroupId = groupIdFromSessionKey(
            ctx?.sessionKey ?? event?.sessionKey,
          );
          const isGroup =
            Boolean(sessionGroupId) ||
            event?.isGroup === true ||
            String(ctx?.conversationId ?? '').includes('@g.us');
          const groupId =
            sessionGroupId ||
            String(ctx?.conversationId ?? event?.chatId ?? '').trim();
          const parsed = parseCommand(commandBody);
          const rawVerb = parsed?.verb ?? '';
          const verb = DOC_VERB_ALIASES.get(rawVerb) ?? rawVerb;
          const allowed = canUseBot(access, sender, {
            isGroup,
            groupId,
          });
          const owner = isOwner(ctx);
          const groupAuthorized =
            !isGroup || access.groups.includes(groupId);
          const privileged = isAdmin(access, sender) || owner;
          const groupActor = isGroup
            ? await resolveGroupActor(ctx, event)
            : null;
          const commandCompany =
            groupActor?.found
              ? groupActor.company
              : !isGroup
                ? await currentCompanyCode()
                : null;
          const replyCompanyPrefix = companyReplyPrefix(
            commandCompany,
            isGroup,
            groupActor?.found
              ? groupActor.companyName
              : null,
          );
          const companyRole = await resolveCompanyRole(
            commandCompany,
            sender,
            isGroup ? groupId : '',
            ctx?.accountId ?? DEFAULT_ACCOUNT_ID,
            privileged,
          );
          const clientMember = isClientMember({
            isGroup,
            groupActor,
            companyRole,
          });
          const accountingAdmin =
            privileged ||
            ['platform_admin', 'company_admin', 'accountant'].includes(
              companyRole,
            );
          const companyAdmin =
            privileged ||
            ['platform_admin', 'company_admin'].includes(companyRole);
          const reportReader =
            privileged ||
            ['platform_admin', 'company_admin', 'accountant', 'viewer'].includes(
              companyRole,
            );
          const groupAdmin =
            isGroupAdmin(groupActor, privileged) ||
            accountingAdmin ||
            reportReader;
          const effectiveAllowed =
            allowed ||
            (owner && groupAuthorized) ||
            groupAdmin ||
            accountingAdmin ||
            reportReader ||
            clientMember;
          const groupAccess = !isGroup
            ? { ok: true, company: null }
            : !groupActor?.found
              ? {
                  ok: false,
                  text: '此群組未綁定公司，請先由 會計 / ITE 用 /群組 綁定 <公司編號或公司名> 綁定。',
                }
              : !groupAdmin && !clientMember
                ? {
                    ok: false,
                    text: '⛔ 只有 會計 / ITE 可以執行呢個指令。',
                  }
                : { ok: true, company: groupActor.company };

          if (isBlocked(access, sender)) {
            return { handled: true };
          }

          // Group images must reach before_agent_reply so client_user
          // uploads can create an upload batch. Do not consume them here.
          if (
            isGroup &&
            (mediaEvent || inboundImage) &&
            groupActor?.found
          ) {
            if (inboundImage && isEducationReceiptCaption(body)) {
              // 學費收據相片（家長／任何已授權成員）→ 學費收據核對待確認。
              uploadIntakePending += 1;
              const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;
              void enqueue(async () => {
                try {
                  const imagePath = inboundImagePathFromEvent(
                    body,
                    event,
                    ctx,
                  );
                  const result = await handleEducationReceiptPhoto({
                    company: groupActor.company,
                    imagePath,
                    target: groupId,
                    accountId,
                    actorUserId: sender ? `+${sender}` : null,
                  });
                  await sendWhatsAppText({
                    target: groupId,
                    text: result.text,
                    accountId,
                  });
                } catch (error) {
                  log(
                    `education receipt group error group=${groupId}: ${errorMessage(
                      error,
                    )}`,
                  );
                  try {
                    await sendWhatsAppText({
                      target: groupId,
                      text: '學費收據處理失敗，請稍後再試。',
                      accountId,
                    });
                  } catch {
                    // Best-effort reply.
                  }
                } finally {
                  uploadIntakePending = Math.max(
                    0,
                    uploadIntakePending - 1,
                  );
                  flushUploadBatchCards();
                }
              });
              return { handled: true };
            }
            if (
              inboundImage &&
              isGoodsReceiptCaption(body) &&
              privileged
            ) {
              // 入貨 photo in a bound group → goods receipt lane (not client upload).
              uploadIntakePending += 1;
              const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;
              void enqueue(async () => {
                try {
                  const imagePath = inboundImagePathFromEvent(
                    body,
                    event,
                    ctx,
                  );
                  const result = await goodsReceiptCommands.handlePhoto({
                    company: groupActor.company,
                    imagePath,
                    messageId: event?.messageId ?? ctx?.messageId,
                    target: chatTarget(ctx, event),
                    operator: sender ? `+${sender}` : null,
                  });
                  await sendWhatsAppText({
                    target: groupId,
                    text: result.text,
                    accountId,
                  });
                } catch (error) {
                  log(
                    `goods receipt group error group=${groupId}: ${errorMessage(
                      error,
                    )}`,
                  );
                  try {
                    await sendWhatsAppText({
                      target: groupId,
                      text: '入貨處理失敗，請稍後再試。',
                      accountId,
                    });
                  } catch {
                    // Best-effort reply.
                  }
                } finally {
                  uploadIntakePending = Math.max(
                    0,
                    uploadIntakePending - 1,
                  );
                  flushUploadBatchCards();
                }
              });
              return { handled: true };
            }
            log(
              `media bypass group=${groupId} sender=${sender || '-'} role=${groupActor.role || '-'}`,
            );
            uploadIntakePending += 1;
            const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;
            void enqueue(async () => {
              try {
                await handleGroupImageMessage({
                  body,
                  event,
                  ctx,
                  actor: groupActor,
                  privileged,
                });
              } catch (error) {
                log(
                  `upload intake error group=${groupId}: ${errorMessage(
                    error,
                  )}`,
                );
                try {
                  await sendWhatsAppText({
                    target: groupId,
                    text: '上傳處理失敗，請稍後再試。',
                    accountId,
                  });
                } catch (sendError) {
                  log(
                    `upload error reply failed: ${errorMessage(sendError)}`,
                  );
                }
              } finally {
                uploadIntakePending = Math.max(
                  0,
                  uploadIntakePending - 1,
                );
                flushUploadBatchCards();
              }
            });
            return { handled: true };
          }

          const documentDefaultCustomer =
            groupActor?.customerName ||
            (!isGroup
              ? documentCustomerDefault(chatTarget(ctx, event))
              : '');
          if (
            DOC_COMMANDS.has(verb) &&
            !parseReadCommand(commandBody, verb) &&
            !isDocumentCommandRequest(
              verb,
              commandBody,
              documentDefaultCustomer,
            )
          ) {
            return {
              handled: true,
              text: '未符合要求，請了解再輸入。',
            };
          }

          const isExecutableCommand =
            Boolean(parsed?.verb) &&
            (parsed.explicit ||
              RECOGNIZED_COMMANDS.has(verb) ||
              DOC_COMMANDS.has(verb) ||
              ADMIN_COMMANDS.has(verb) ||
              ['files', 'bankfile', 'ocr'].includes(verb));
          if (
            isExecutableCommand &&
            effectiveAllowed &&
            groupAccess.ok
          ) {
            const waitTarget = chatTarget(ctx, event);
            if (waitTarget) {
              try {
                await sendWhatsAppText({
                  target: waitTarget,
                  text: '⏳ 可能需要數分鐘，請耐心等待…',
                  accountId:
                    ctx?.accountId ?? DEFAULT_ACCOUNT_ID,
                });
              } catch (error) {
                log(
                  `wait message failed: ${errorMessage(error)}`,
                );
              }
            }
          }

          if (verb === 'accept') {
            const result = await handleAcceptInvite(
              commandBody,
              ctx,
              event,
            );
            log(
              `accept invite sender=${sender || '-'} group=${currentGroupId(ctx, event) || '-'}`,
            );
            return {
              handled: true,
              ...(result?.text ? { text: result.text } : {}),
            };
          }

          if (companyNameIntent) {
            const result = await handleCompanyNameIntent(
              companyNameIntent,
              ctx,
              event,
              companyAdmin,
            );
            return {
              handled: true,
              ...(result?.text ? { text: result.text } : {}),
            };
          }

          if (verb === 'group') {
            const groupAction = String(commandBody ?? '')
              .replace(/^\s*\/?group\b/i, '')
              .trim()
              .split(/\s+/)[0]
              ?.toLowerCase() || 'show';
            const groupReadOnly = [
              'show',
              'info',
              'find',
            ].includes(groupAction);
            // The person who created a brand-new group is the WhatsApp
            // superadmin/owner. Let them perform the first /group bind even
            // though there is no company binding yet.
            let groupCreator = false;
            if (
              isGroup &&
              !groupActor?.found &&
              ['bind', 'build'].includes(groupAction) &&
              typeof ctx?.groupMetadata === 'function'
            ) {
              try {
                const meta = await ctx.groupMetadata();
                if (meta) {
                  const senderIds = new Set(
                    [
                      normalizePhone(
                        ctx?.senderPhone ??
                          event?.senderPhone ??
                          '',
                      ),
                      normalizePhone(
                        ctx?.senderId ?? event?.senderId,
                      ),
                      sender,
                    ].filter(Boolean),
                  );
                  const creatorIds = new Set(
                    [
                      meta.owner,
                      meta.subjectOwner,
                      ...(Array.isArray(meta.participants)
                        ? meta.participants
                            .filter(
                              (participant) =>
                                String(
                                  participant?.admin ?? '',
                                ).toLowerCase() ===
                                'superadmin',
                            )
                            .map((participant) => participant.id)
                        : []),
                    ]
                      .map(normalizePhone)
                      .filter(Boolean),
                  );
                  groupCreator = [...senderIds].some((id) =>
                    creatorIds.has(id),
                  );
                  log(
                    `group creator check group=${groupId} sender=${
                      sender || '-'
                    } creator=${groupCreator}`,
                  );
                }
              } catch (error) {
                log(
                  `group metadata check failed group=${groupId}: ${errorMessage(
                    error,
                  )}`,
                );
              }
            }
            if (
              !companyAdmin &&
              !groupCreator &&
              !(groupReadOnly && reportReader)
            ) {
              await auditAuthorizationDenied(
                commandCompany,
                sender,
                isGroup ? groupId : '',
                ctx?.accountId ?? DEFAULT_ACCOUNT_ID,
                groupReadOnly ? 'tenant.read' : 'group.manage',
              );
              return {
                handled: true,
                text: groupReadOnly
                  ? '⛔ 你嘅 role 唔可以睇 group。'
                  : '⛔ 你嘅 role 唔可以管理群組綁定。',
              };
            }
            const result = await handleGroupCommand(
              commandBody,
              ctx,
              event,
              companyAdmin || groupCreator,
            );
            if (
              groupCreator &&
              ['bind', 'build'].includes(groupAction)
            ) {
              await grantGroupCreatorPlatformAdmin({
                groupId,
                accountId:
                  ctx?.accountId ?? DEFAULT_ACCOUNT_ID,
                ctx,
                event,
                sender,
              });
            }
            log(
              `group command sender=${sender || '-'} group=${currentGroupId(ctx, event) || '-'}`,
            );
            return {
              handled: true,
              ...(result?.text ? { text: result.text } : {}),
            };
          }

          if (
            verb === 'file' ||
            verb === 'confirm' ||
            verb === 'skip' ||
            verb === 'edit' ||
            verb === 'fix' ||
            verb === 'match'
          ) {
            if (!accountingAdmin && !clientMember) {
              await auditAuthorizationDenied(
                commandCompany,
                sender,
                isGroup ? groupId : '',
                ctx?.accountId ?? DEFAULT_ACCOUNT_ID,
                verb === 'confirm' ? 'upload.confirm' : 'upload.file',
              );
              return {
                handled: true,
                text: '⛔ 你嘅 role 唔可以 file / confirm。',
              };
            }
            const result =
              verb === 'file'
                ? await handleUploadFileCommand(
                    commandBody,
                    ctx,
                    event,
                    accountingAdmin,
                  )
                : verb === 'confirm'
                  ? await handleUploadConfirmCommand(
                      commandBody,
                      ctx,
                      event,
                      accountingAdmin,
                    )
                  : verb === 'edit' || verb === 'fix'
                    ? await handleUploadEditCommand(
                        commandBody,
                        ctx,
                        event,
                        accountingAdmin,
                      )
                    : verb === 'match'
                      ? await handleUploadMatchCommand(
                          commandBody,
                          ctx,
                          event,
                          accountingAdmin,
                        )
                      : await handleUploadSkipCommand(
                          commandBody,
                          ctx,
                          event,
                          accountingAdmin,
                        );
            log(
              `${verb} command sender=${sender || '-'} group=${currentGroupId(ctx, event) || '-'}`,
            );
            return {
              handled: true,
              ...(result?.text
                ? { text: `${replyCompanyPrefix}${result.text}` }
                : {}),
            };
          }

          if (verb === 'tenant') {
            const result = await handleTenantCommand(
              commandBody,
              ctx,
              event,
              companyAdmin,
              reportReader,
              commandCompany,
              companyRole === 'platform_admin',
            );
            log(
              `tenant command sender=${sender || '-'} group=${currentGroupId(ctx, event) || '-'}`,
            );
            return {
              handled: true,
              ...(result?.text ? { text: result.text } : {}),
            };
          }

          if (verb === 'renewal') {
            const result = await handleRenewalCommand(
              commandBody,
              ctx,
              event,
              {
                company: commandCompany,
                isGroup,
                groupId,
                companyAdmin,
                reportReader,
              },
            );
            log(
              `renewal command sender=${sender || '-'} group=${currentGroupId(ctx, event) || '-'}`,
            );
            return {
              handled: true,
              ...(result?.text
                ? { text: `${replyCompanyPrefix}${result.text}` }
                : {}),
            };
          }

          if (verb === 'education') {
            if (!effectiveAllowed) {
              if (isGroup && !groupAuthorized && privileged) {
                return {
                  handled: true,
                  text: '此群組未授權，請先喺群組打 /授權群組。',
                };
              }
              return { handled: true };
            }
            if (!companyAdmin && !accountingAdmin && !reportReader) {
              return {
                handled: true,
                text: '⛔ 你嘅 role 唔可以用教育指令。',
              };
            }
            const result = await handleEducationCommand(
              commandBody,
              ctx,
              event,
              {
                company: commandCompany,
                isGroup,
                groupId,
                companyAdmin,
                accountingAdmin,
                reportReader,
              },
            );
            log(
              `education command sender=${sender || '-'} group=${currentGroupId(ctx, event) || '-'}`,
            );
            return {
              handled: true,
              ...(result?.text
                ? { text: `${replyCompanyPrefix}${result.text}` }
                : {}),
            };
          }

          if (verb === 'status' || verb === 'monitor') {
            const result = await handleMonitorCommand(reportReader);
            log(
              `monitor command sender=${sender || '-'} group=${currentGroupId(ctx, event) || '-'}`,
            );
            return {
              handled: true,
              ...(result?.text ? { text: result.text } : {}),
            };
          }

          if (workspaceIntent) {
            if (!effectiveAllowed) {
              return { handled: true };
            }
            const result = await handleWorkspaceIntent(
              commandBody,
              ctx,
              event,
            );
            log(
              `workspace intent sender=${sender || '-'} target=${chatTarget(ctx, event) || '-'}`,
            );
            return {
              handled: true,
              ...(result?.text ? { text: result.text } : {}),
            };
          }

          const invoiceState = readInvoiceState();
          const invoiceTarget = chatTarget(ctx, event);
          const pendingInvoice =
            invoiceState?.quoteNumber &&
            invoiceState.target === invoiceTarget &&
            typeof invoiceState.savedAt === 'number' &&
            Date.now() - invoiceState.savedAt <= MAX_STATE_AGE_MS;
          const exactYes = /^\s*yes\s*$/i.test(commandBody);
          const yesInvoice =
            exactYes && Boolean(pendingInvoice);
          if (yesInvoice) {
            if (!effectiveAllowed) {
              if (isGroup && !groupAuthorized && privileged) {
                return {
                  handled: true,
                  text: '此群組未授權，請先喺群組打 /授權群組。',
                };
              }
              return { handled: true };
            }
            if (!privileged && !clientMember) {
              return {
                handled: true,
                text: '⛔ 只有管理員可以用呢個指令。',
              };
            }
            const result = await executePendingInvoice(invoiceState);
            return {
              handled: true,
              ...(result?.text ? { text: result.text } : {}),
            };
          }
          if (
            exactYes &&
            !pendingReceipt &&
            invoiceState?.quoteNumber &&
            invoiceState.target === invoiceTarget
          ) {
            return {
              handled: true,
              text: '⌛ 發票預覽已過期，請再打 /發票 <完整15位報價版本>。',
            };
          }

          if (verb === 'myid') {
            return {
              handled: true,
              text: myIdReply(ctx, event, {
                privileged,
                companyRole,
                groupActor,
                isGroup,
              }),
            };
          }

          if (verb === 'help') {
            const helpArg = String(commandBody ?? '')
              .replace(/^\s*\/?help\b/i, '')
              .trim()
              .toLowerCase();
            const detailed = ['detail', 'all', 'full'].includes(
              helpArg,
            );
            if (!detailed) {
              return { handled: true, text: basicHelpText() };
            }
            const groupRole = groupActor?.role ?? null;
            const roleLabel = privileged
              ? 'bot admin/owner'
              : ['they_admin', 'we_super_admin'].includes(groupRole)
                ? groupRole
                : companyRole ?? groupRole ?? 'no role';
            return {
              handled: true,
              text: `👤 你嘅 role: ${roleLabel}\n\n${helpText()}`,
            };
          }

          if (ADMIN_COMMANDS.has(verb)) {
            const groupScopedAdmin =
              isGroup &&
              ['addgroup', 'ungroup'].includes(verb) &&
              companyAdmin;
            if (
              !privileged &&
              companyRole !== 'platform_admin' &&
              !groupScopedAdmin
            ) {
              await auditAuthorizationDenied(
                commandCompany,
                sender,
                isGroup ? groupId : '',
                ctx?.accountId ?? DEFAULT_ACCOUNT_ID,
                'user.manage',
              );
              if (!effectiveAllowed) return { handled: true };
              return {
                handled: true,
                text: '⛔ 只有 platform admin 可以用呢個指令。',
              };
            }
            const result = await handleAdminCommand(
              verb,
              parsed?.args ?? [],
              ctx,
              event,
              access,
              { isGroup, groupId },
            );
            log(
              `admin command=${verb} sender=${sender || '-'} group=${groupId || '-'}`,
            );
            return {
              handled: true,
              ...(result?.text ? { text: result.text } : {}),
            };
          }

          if (!mediaEvent && !explicit && pdfIntent && !yesPending) {
            if (!effectiveAllowed) {
              if (isGroup && !groupAuthorized && privileged) {
                return {
                  handled: true,
                  text: '此群組未授權，請先喺群組打 /授權群組。',
                };
              }
              return { handled: true };
            }
            if (!accountingAdmin && !clientMember) {
              await auditAuthorizationDenied(
                commandCompany,
                sender,
                isGroup ? groupId : '',
                ctx?.accountId ?? DEFAULT_ACCOUNT_ID,
                'report.read',
              );
              return {
                handled: true,
                text: '⛔ 你嘅 role 唔可以用 PDF intent。',
              };
            }

            if (!groupAccess.ok) {
              return { handled: true, text: groupAccess.text };
            }
            let skipPdf = Boolean(goodsPending);
            if (/^\s*yes\s*$/i.test(commandBody)) {
              try {
                const company =
                  groupAccess.company || (await currentCompanyCode());
                const pending = await runAcc([
                  'receipt',
                  'list',
                  '--company',
                  company,
                  '--status',
                  'pending',
                  '--json',
                ]);
                skipPdf =
                  Boolean(goodsPending) ||
                  (Array.isArray(pending) && pending.length > 0);
              } catch {
                skipPdf = Boolean(goodsPending);
              }
            }

            if (!skipPdf) {
              const result = await handlePdfIntent(
                commandBody,
                ctx,
                event,
                groupAccess.company,
              );
              log(
                `pdf intent sender=${sender || '-'} target=${chatTarget(ctx, event) || '-'}`,
              );
              return {
                handled: true,
                ...(result?.text
                  ? { text: `${replyCompanyPrefix}${result.text}` }
                  : {}),
              };
            }
          }

          if (!mediaEvent && !explicit && receiptIntent) {
            if (!effectiveAllowed) {
              if (isGroup && !groupAuthorized && privileged) {
                return {
                  handled: true,
                  text: '此群組未授權，請先喺群組打 /授權群組。',
                };
              }
              return { handled: true };
            }
            if (!privileged) {
              return {
                handled: true,
                text: '⛔ 只有管理員可以用呢個指令。',
              };
            }
            const result = await handleReceiptIntent(
              commandBody,
              groupAccess.company,
            );
            log(
              `receipt intent sender=${sender || '-'} target=${chatTarget(ctx, event) || '-'}`,
            );
            return {
              handled: true,
              ...(result?.text
                ? { text: `${replyCompanyPrefix}${result.text}` }
                : {}),
            };
          }

          const readSpec = parseReadCommand(
            commandBody,
            verb,
          );
          if (readSpec) {
            if (!effectiveAllowed) {
              return { handled: true };
            }
            if (!reportReader) {
              return {
                handled: true,
                text: '⛔ 你嘅 role 唔可以讀取呢啲資料。',
              };
            }
            if (
              (readSpec.kind === 'user' ||
                (readSpec.kind === 'dropbox' &&
                  readSpec.action !== 'status')) &&
              !companyAdmin
            ) {
              return {
                handled: true,
                text: '⛔ 只有 會計 / ITE 可以讀取呢啲資料。',
              };
            }
            if (!groupAccess.ok) {
              return { handled: true, text: groupAccess.text };
            }
            const result = await handleReadCommand(
              readSpec,
              ctx,
              event,
              groupAccess.company || commandCompany,
            );
            log(
              `read command sender=${sender || '-'} kind=${readSpec.kind} action=${readSpec.action}`,
            );
            return {
              handled: true,
              ...(result?.text
                ? { text: `${replyCompanyPrefix}${result.text}` }
                : {}),
            };
          }

          // TEST ENV: LOBSTER_RECEIPT_OPEN=1 opens standalone receipts to
          // any effectiveAllowed role. Set it to 0 to restore the old gate.
          const receiptOpen =
            verb === 'receipt' &&
            RECEIPT_MODE === 'standalone' &&
            RECEIPT_OPEN;
          if (
            DOC_COMMANDS.has(verb) &&
            (parsed?.explicit ||
              isDocumentCommandText(
                verb,
                commandBody,
                documentDefaultCustomer,
              ))
          ) {
            if (!effectiveAllowed) {
              if (isGroup && !groupAuthorized && privileged) {
                return {
                  handled: true,
                  text: '此群組未授權，請先喺群組打 /授權群組。',
                };
              }
              return { handled: true };
            }
            if (
              !accountingAdmin &&
              !clientMember &&
              !receiptOpen
            ) {
              await auditAuthorizationDenied(
                commandCompany,
                sender,
                isGroup ? groupId : '',
                ctx?.accountId ?? DEFAULT_ACCOUNT_ID,
                'document.issue',
              );
              return {
                handled: true,
                text: '⛔ 你嘅 role 唔可以出單。',
              };
            }
            if (!groupAccess.ok) {
              return { handled: true, text: groupAccess.text };
            }
            const result = await handleDocumentCommand(
              verb,
              commandBody,
              ctx,
              event,
              groupAccess.company,
              groupActor?.customerName ?? '',
            );
            return {
              handled: true,
              ...(result?.text
                ? { text: `${replyCompanyPrefix}${result.text}` }
                : {}),
            };
          }

          if (
            verb === 'ocr' &&
            (parsed?.explicit || isOcrCommandText(commandBody))
          ) {
            if (!effectiveAllowed) {
              if (isGroup && !groupAuthorized && privileged) {
                return {
                  handled: true,
                  text: '此群組未授權，請先喺群組打 /授權群組。',
                };
              }
              return { handled: true };
            }
            if (!reportReader) {
              await auditAuthorizationDenied(
                commandCompany,
                sender,
                isGroup ? groupId : '',
                ctx?.accountId ?? DEFAULT_ACCOUNT_ID,
                'report.read',
              );
              return {
                handled: true,
                text: '⛔ 你嘅 role 唔可以睇 OCR。',
              };
            }
            if (!groupAccess.ok) {
              return { handled: true, text: groupAccess.text };
            }
            const result = await handleOcrCommand(
              commandBody,
              groupAccess.company,
            );
            log(
              `ocr command sender=${sender || '-'} target=${chatTarget(ctx, event) || '-'}`,
            );
            return {
              handled: true,
              ...(result?.text
                ? { text: `${replyCompanyPrefix}${result.text}` }
                : {}),
            };
          }

          if (verb === 'recurring') {
            if (!effectiveAllowed) {
              if (isGroup && !groupAuthorized && privileged) {
                return {
                  handled: true,
                  text: '此群組未授權，請先喺群組打 /授權群組。',
                };
              }
              return { handled: true };
            }
            const recurringAction = recurringSubcommand(commandBody);
            const dmSubscription =
              recurringAction === 'dm' ||
              recurringAction === 'notify';
            if (!dmSubscription && !accountingAdmin) {
              await auditAuthorizationDenied(
                commandCompany,
                sender,
                isGroup ? groupId : '',
                ctx?.accountId ?? DEFAULT_ACCOUNT_ID,
                'document.issue',
              );
              return {
                handled: true,
                text: '⛔ 你嘅 role 唔可以用 recurring。',
              };
            }
            if (dmSubscription) {
              if (isGroup && !groupActor?.found) {
                return {
                  handled: true,
                  text: '此群組未綁定公司，請先由 會計 / ITE 用 /群組 綁定 <公司編號或公司名> 綁定。',
                };
              }
            } else if (!groupAccess.ok) {
              return { handled: true, text: groupAccess.text };
            }
            const result = await handleRecurringCommand(
              commandBody,
              ctx,
              event,
              groupActor?.found
                ? groupActor.company
                : groupAccess.company,
            );
            log(
              `recurring command sender=${sender || '-'} target=${chatTarget(ctx, event) || '-'}`,
            );
            return {
              handled: true,
              ...(result?.text
                ? { text: `${replyCompanyPrefix}${result.text}` }
                : {}),
            };
          }

          if (verb === 'tree') {
            if (!effectiveAllowed) {
              if (isGroup && !groupAuthorized && privileged) {
                return {
                  handled: true,
                  text: '此群組未授權，請先喺群組打 /授權群組。',
                };
              }
              return { handled: true };
            }
            if (!reportReader && !clientMember) {
              return {
                handled: true,
                text: '⛔ 你嘅 role 唔可以睇 tree。',
              };
            }
            if (!groupAccess.ok) {
              return { handled: true, text: groupAccess.text };
            }
            const result = await handleTreeCommand(
              commandBody,
              ctx,
              event,
              groupAccess.company,
            );
            log(
              `tree command sender=${sender || '-'} target=${chatTarget(ctx, event) || '-'}`,
            );
            return {
              handled: true,
              ...(result?.text
                ? { text: `${replyCompanyPrefix}${result.text}` }
                : {}),
            };
          }

          if (verb === 'sendme') {
            if (!effectiveAllowed) {
              return { handled: true };
            }
            if (!accountingAdmin && !clientMember) {
              return {
                handled: true,
                text: '⛔ 只有 會計 / ITE 可以用 /傳送。',
              };
            }
            if (!groupAccess.ok) {
              return { handled: true, text: groupAccess.text };
            }
            const result = await handleSendMeCommand(
              commandBody,
              ctx,
              event,
              groupAccess.company,
            );
            log(
              `sendme command sender=${sender || '-'} query=${String(
                commandBody ?? '',
              )
                .replace(/^\s*\/?sendme\b/i, '')
                .trim()
                .slice(0, 80)}`,
            );
            return {
              handled: true,
              ...(result?.text
                ? { text: `${replyCompanyPrefix}${result.text}` }
                : {}),
            };
          }

          if (
            ['files', 'bankfile', 'get', 'find', 'zip'].includes(
              verb,
            )
          ) {
            if (!effectiveAllowed) {
              if (isGroup && !groupAuthorized && privileged) {
                return {
                  handled: true,
                  text: '此群組未授權，請先喺群組打 /授權群組。',
                };
              }
              return { handled: true };
            }
            if (!reportReader && !clientMember) {
              return {
                handled: true,
                text: '⛔ 你嘅 role 唔可以睇 files。',
              };
            }
            if (!groupAccess.ok) {
              return { handled: true, text: groupAccess.text };
            }
            let result;
            if (verb === 'files') {
              result = await handleFilesCommand(
                commandBody,
                ctx,
                event,
                groupAccess.company,
                { companyAdmin: companyAdmin || clientMember },
              );
            } else if (verb === 'get') {
              result = await handleGetCommand(
                commandBody,
                ctx,
                event,
                groupAccess.company,
              );
            } else if (verb === 'find') {
              result = await handleFindCommand(
                commandBody,
                ctx,
                event,
                groupAccess.company,
              );
            } else if (verb === 'zip') {
              result = await handleZipCommand(
                commandBody,
                ctx,
                event,
                groupAccess.company,
              );
            } else {
              result = await handleBankFileCommand(
                commandBody,
                ctx,
                event,
                groupAccess.company,
              );
            }
            log(
              `${verb} command sender=${sender || '-'} target=${chatTarget(ctx, event) || '-'}`,
            );
            return {
              handled: true,
              ...(result?.text
                ? { text: `${replyCompanyPrefix}${result.text}` }
                : {}),
            };
          }

          const naturalReminder =
            !parsed?.explicit &&
            /(提醒我|提我|remind me)/i.test(commandBody);
          if (
            RECOGNIZED_COMMANDS.has(verb) ||
            naturalReminder
          ) {
            if (!effectiveAllowed) return { handled: true };
          }

          const result = await handleCommandText(
            commandBody,
            ctx,
            event,
            {
              companyAdmin,
              reportReader,
              company: commandCompany,
              isGroup,
              groupId,
            },
          );
          if (!result) {
            if (!effectiveAllowed) return { handled: true };
            return;
          }
          log(
            `command channel=${ctx?.channelId ?? event?.channel ?? '-'} account=${ctx?.accountId ?? '-'} sender=${sender || '-'} body=${body.slice(0, 80)}`,
          );
          return { handled: true, text: result.text };
        } catch (error) {
          log(`command error: ${errorMessage(error)}`);
          return {
            handled: true,
            text: `指令失敗：${errorMessage(error)}`,
          };
        }
      },
      { timeoutMs: 300_000 },
    );

    api.on('message_sending', async (event, ctx) => {
      const channel = String(ctx?.channelId ?? '').toLowerCase();
      if (channel && !channel.includes('whatsapp')) return;
      const content = String(event?.content ?? '');
      const pdfPath = extractProjectPdfPath(content);
      if (pdfPath) {
        const target = String(event?.to ?? '').trim();
        if (!target) {
          return { content: 'PDF 發送失敗：找不到發送目標。' };
        }
        try {
          await sendWhatsAppMedia({
            target,
            mediaPath: pdfPath,
            caption: '已為你發送 PDF。',
            accountId: ctx?.accountId ?? DEFAULT_ACCOUNT_ID,
          });
          log(
            `outbound pdf intercepted target=${target} file=${path.basename(pdfPath)}`,
          );
          return { cancel: true };
        } catch (error) {
          log(
            `outbound pdf intercept failed: ${errorMessage(error)}`,
          );
          return {
            content: 'PDF 發送失敗，請稍後再試。',
          };
        }
      }
      if (!/^ℹ️ Help\b/.test(content)) return;
      if (!content.includes('/commands')) return;
      log('rewrote native /help for WhatsApp');
      return { content: basicHelpText() };
    });

    api.registerCommand({
      name: 'company',
      description: 'Select/create a company; bank set/show',
      acceptsArgs: true,
      handler: async (ctx) => {
        try {
          const result = await handleCompanyCommand(
            tokenize(ctx.args ?? ''),
            ctx,
            { explicit: true },
          );
          return { text: result.text };
        } catch (error) {
          log(`company command error: ${errorMessage(error)}`);
          return { text: `指令失敗：${errorMessage(error)}` };
        }
      },
    });

    api.on(
      'before_agent_reply',
      async (event, ctx) => {
        const body = String(event?.cleanedBody ?? '');
        if (!isWhatsApp(ctx)) return;

        const access = loadAccess(ACCESS_FILE, OWNER_PHONE);
        const sender = resolveSenderPhone(ctx, event);
        const sessionGroupId = groupIdFromSessionKey(
          ctx?.sessionKey ?? event?.sessionKey,
        );
        const isGroup =
          Boolean(sessionGroupId) ||
          event?.isGroup === true ||
          String(ctx?.conversationId ?? '').includes('@g.us');
        const groupId =
          sessionGroupId ||
          String(ctx?.conversationId ?? event?.chatId ?? '').trim();
        const groupAuthorized =
          !isGroup || access.groups.includes(groupId);
        const effectiveAllowed =
          canUseBot(access, sender, { isGroup, groupId }) ||
          (isOwner(ctx) && groupAuthorized);
        const privileged =
          isAdmin(access, sender) || isOwner(ctx);
        const forwarded =
          event?.isForwarded === true || ctx?.isForwarded === true;
        const imageMessage =
          eventHasUploadMedia(ctx, event) ||
          isImageMessage(body);
        if (isBlocked(access, sender)) {
          return { handled: true };
        }

        if (isGroup && imageMessage && groupId.includes('@g.us')) {
          uploadIntakePending += 1;
          return enqueue(async () => {
            try {
              const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;
              const binding = await runAcc([
                'group',
                'resolve',
                '--group-jid',
                groupId,
                '--account',
                accountId,
                '--sender',
                sender,
                '--json',
              ]);
              if (!binding.found) {
                return {
                  handled: true,
                  reply: {
                    text: '此群組未綁定公司，請先由 會計 / ITE 用 /群組 綁定 <公司編號或公司名> 綁定。',
                  },
                };
              }
              if (
                !forwarded &&
                (privileged || binding.role === 'we_super_admin')
              ) {
                log(
                  `group admin upload ignored group=${groupId} sender=${sender}`,
                );
                return { handled: true };
              }
              if (
                !forwarded &&
                !['client_user', 'they_admin'].includes(
                  binding.role,
                )
              ) {
                return { handled: true };
              }
              const imagePath = inboundImagePathFromEvent(
                body,
                event,
                ctx,
              );
              const intakeArgs = [
                'upload',
                'intake',
                '--company',
                binding.company.code,
                '--group-jid',
                groupId,
                '--account',
                accountId,
                '--uploader',
                sender || 'unknown',
                '--uploader-phone',
                sender ? `+${sender}` : '',
                '--source-message-id',
                String(
                  event?.messageId ??
                    ctx?.messageId ??
                    `upload:${Date.now()}:${sender}`,
                ),
              ];
              if (!imagePath) {
                log(
                  `upload media path missing group=${groupId} sender=${sender || '-'} body=${body.slice(0, 200)}`,
                );
                return {
                  handled: true,
                  reply: {
                    text: '⚠️ 搵唔到呢個群組嘅上傳檔案，請再上傳一次。',
                  },
                };
              }
              intakeArgs.push('--file', imagePath);
              const originalFilename =
                inboundOriginalFilename(event);
              if (originalFilename) {
                intakeArgs.push(
                  '--original-filename',
                  originalFilename,
                );
              }
              intakeArgs.push('--json');
              const result = await runAcc(intakeArgs);
              clearInvoiceState();
              if (result.status !== 'duplicate') {
                queueUploadBatchCard({
                  company: binding.company.code,
                  batchId: result.batchId,
                  groupId,
                  accountId,
                });
              }
              log(
                `upload intake batch=${result.batchId} item=${result.itemId} seq=${result.sequenceNo} status=${result.status} group=${groupId}`,
              );
              return { handled: true };
            } catch (error) {
              log(
                `upload intake error group=${groupId}: ${errorMessage(
                  error,
                )}`,
              );
              return {
                handled: true,
                reply: {
                  text: '上傳處理失敗，請稍後再試。',
                },
              };
            } finally {
              uploadIntakePending = Math.max(
                0,
                uploadIntakePending - 1,
              );
              flushUploadBatchCards();
            }
          });
        }

        if (!effectiveAllowed) {
          return { handled: true };
        }

        if (imageMessage && isEducationReceiptCaption(body)) {
          return enqueue(async () => {
            try {
              const company = await currentCompanyCode();
              const imagePath = inboundImagePathFromEvent(
                body,
                event,
                ctx,
              );
              const result = await handleEducationReceiptPhoto({
                company,
                imagePath,
                target: chatTarget(ctx, event),
                accountId: ctx?.accountId ?? DEFAULT_ACCOUNT_ID,
                actorUserId: sender ? `+${sender}` : null,
              });
              return { handled: true, reply: { text: result.text } };
            } catch (error) {
              log(
                `education receipt photo error: ${errorMessage(error)}`,
              );
              return {
                handled: true,
                reply: { text: '學費收據處理失敗，請稍後再試。' },
              };
            }
          });
        }

        if (!isOwner(ctx)) {
          if (imageMessage) {
            return {
              handled: true,
              reply: { text: '只有 owner 可以上傳收據。' },
            };
          }
          if (isYesMessage(body) && readState()?.status === 'pending') {
            return {
              handled: true,
              reply: { text: '只有 owner 可以確認收據。' },
            };
          }
          return;
        }

        if (imageMessage) {
          if (isGoodsReceiptCaption(body)) {
            return enqueue(async () => {
              try {
                const company = await currentCompanyCode();
                const imagePath = inboundImagePathFromEvent(
                  body,
                  event,
                  ctx,
                );
                const result = await goodsReceiptCommands.handlePhoto({
                  company,
                  imagePath,
                  messageId: event?.messageId ?? ctx?.messageId,
                  target: chatTarget(ctx, event),
                });
                log(
                  `goods receipt intake target=${chatTarget(ctx, event)} status=${result.handled ? 'ok' : '-'}`,
                );
                return { handled: true, reply: { text: result.text } };
              } catch (error) {
                log(
                  `goods receipt intake error: ${
                    error instanceof Error ? error.message : String(error)
                  }`,
                );
                return {
                  handled: true,
                  reply: {
                    text: '入貨處理失敗，請稍後再試。',
                  },
                };
              }
            });
          }
          return enqueue(async () => {
            const started = Date.now();
            try {
              const company = await currentCompanyCode();
              const result = await runAcc([
                'receipt',
                'ingest',
                '--company',
                company,
                '--latest',
                '--json',
              ]);
              const elapsedMs = Date.now() - started;
              log(
                `ingest ${result.ingestId ?? '-'} status=${result.status} company=${company} totalMs=${elapsedMs}`,
              );
              clearInvoiceState();
              if (result.status === 'pending') {
                writeState({
                  ...result,
                  company,
                  target: chatTarget(ctx, event),
                  savedAt: Date.now(),
                });
              }
              return {
                handled: true,
                reply: { text: pendingReply(result) },
              };
            } catch (error) {
              log(
                `ingest error: ${
                  error instanceof Error ? error.message : String(error)
                }`,
              );
              return {
                handled: true,
                reply: {
                  text: 'Receipt OCR failed. Please resend a clearer photo.',
                },
              };
            }
          });
        }

        const goodsText = await goodsReceiptCommands.handlePendingText({
          body,
          target: chatTarget(ctx, event),
        });
        if (goodsText?.handled) {
          return { handled: true, reply: { text: goodsText.text } };
        }

        if (isYesMessage(body)) {
          const explicit = body.match(/\bYES\s+(rin_[A-Za-z0-9-]+)/i)?.[1];
          const state = readState();
          const yesTarget = chatTarget(ctx, event);
          if (
            explicit &&
            state?.target &&
            state.target !== yesTarget
          ) {
            return {
              handled: true,
              reply: {
                text: '⛔ 呢個 receipt 唔屬於呢個 group。',
              },
            };
          }
          const freshState =
            state &&
            state.status === 'pending' &&
            state.target === yesTarget &&
            Date.now() - state.savedAt <= MAX_STATE_AGE_MS
              ? state
              : null;

          let ingestId = explicit ?? freshState?.ingestId;
          const company =
            freshState?.company ?? (await currentCompanyCode());

          if (!ingestId) {
            try {
              const pending = await runAcc([
                'receipt',
                'list',
                '--company',
                company,
                '--status',
                'pending',
                '--json',
              ]);
              const rows = Array.isArray(pending) ? pending : [];
              if (rows.length === 1) {
                ingestId = rows[0].id;
              } else if (rows.length > 1) {
                const lines = rows.map(
                  (row) =>
                    `- ${row.id}${row.payment_number ? ` (${row.payment_number})` : ''}`,
                );
                return {
                  handled: true,
                  reply: {
                    text: `Multiple pending receipts:\n${lines.join('\n')}\nReply YES <ingest-id>.`,
                  },
                };
              } else {
                return;
              }
            } catch (error) {
              log(
                `pending list error: ${
                  error instanceof Error ? error.message : String(error)
                }`,
              );
              return;
            }
          }

          return enqueue(async () => {
            const started = Date.now();
            try {
              const result = await runAcc([
                'receipt',
                'confirm',
                '--company',
                company,
                '--id',
                ingestId,
                '--json',
              ]);
              const elapsedMs = Date.now() - started;
              log(
                `confirm ${result.ingestId ?? ingestId} company=${company} totalMs=${elapsedMs}`,
              );
              clearState();
              return {
                handled: true,
                reply: { text: confirmedReply(result) },
              };
            } catch (error) {
              log(
                `confirm error: ${
                  error instanceof Error ? error.message : String(error)
                }`,
              );
              return {
                handled: true,
                reply: {
                  text: 'Receipt confirmation failed. Please try again.',
                },
              };
            }
          });
        }

        return;
      },
      { eligibleTriggers: ['user'], timeoutMs: 300_000 },
    );
  },
});
