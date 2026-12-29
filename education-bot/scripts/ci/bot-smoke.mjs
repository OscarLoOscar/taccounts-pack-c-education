import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const PROJECT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);
const ACC = path.join(PROJECT, 'bin', 'acc');
const round = String(process.argv[2] ?? '1');
const root = fs.mkdtempSync(
  path.join(os.tmpdir(), `lobster-bot-smoke-r${round}-`),
);
const stateDir = path.join(root, 'state');
const bridgeHome = path.join(root, 'bridge');
const groupJid = `12036300000000${round}777@g.us`;
const owner = '15550000001';
const customer = `QA Round ${round} Customer Ltd`;
const supplier = `QA Round ${round} Supplier`;
const price = String(1000 * Number(round));
const qty = String(Number(round));
const expiry = `2027-0${round}-15`;
const frequency =
  round === '1' ? 'daily' : round === '2' ? 'weekly' : 'monthly';

fs.mkdirSync(stateDir, { recursive: true });
fs.mkdirSync(bridgeHome, { recursive: true });

process.env.LOBSTER_HOME = root;
process.env.LOBSTER_BRIDGE_HOME = bridgeHome;
process.env.LOBSTER_STATE_DIR = stateDir;
process.env.LOBSTER_WA_CLI = path.join(
  PROJECT,
  'scripts',
  'ci',
  'fake-wa.mjs',
);
process.env.LOBSTER_OWNER_PHONE = `+${owner}`;

fs.writeFileSync(
  path.join(stateDir, 'access.json'),
  JSON.stringify(
    {
      owner,
      admins: [owner],
      allowlist: [],
      blocklist: [],
      groups: [groupJid],
      groupOpen: [groupJid],
    },
    null,
    2,
  ),
  { mode: 0o600 },
);

function acc(args, allowFail = false) {
  try {
    return execFileSync(ACC, args, {
      env: process.env,
      encoding: 'utf8',
      stdio: 'pipe',
    });
  } catch (error) {
    if (allowFail) {
      return `FAIL:${error.status ?? '?'}:${
        String(error.stderr ?? error.message).slice(0, 300)
      }`;
    }
    throw error;
  }
}

function accJson(args) {
  return JSON.parse(acc(args));
}

acc(['init']);
acc(['company', 'number', 'set', '--code', 'LAC', '--number', '001']);
acc([
  'party',
  'create',
  '--company',
  'LAC',
  '--name',
  customer,
  '--type',
  'customer',
]);
acc([
  'party',
  'create',
  '--company',
  'LAC',
  '--name',
  supplier,
  '--type',
  'supplier',
]);
acc([
  'group',
  'bind',
  '--company',
  'LAC',
  '--group-jid',
  groupJid,
  '--account',
  'test01',
  '--customer',
  customer,
  '--json',
]);
acc([
  'group',
  'invite',
  '--group-jid',
  groupJid,
  '--url',
  `https://chat.whatsapp.com/QAR${round}`,
  '--account',
  'test01',
  '--json',
]);
acc([
  'company',
  'bank',
  'set',
  '--code',
  'LAC',
  '--bank-name',
  'HSBC',
  '--account-name',
  customer,
  '--account-number',
  `123-456-${round}00`,
  '--fps-id',
  `FPS-QA-${round}`,
]);

acc([
  'quote',
  'new',
  '--company',
  'LAC',
  '--customer',
  customer,
  '--date',
  '2026-12-04',
  '--item',
  `QA Service ${round}|${qty}|${price}|4100`,
]);
const quotes = accJson([
  'quote',
  'list',
  '--company',
  'LAC',
  '--json',
]);
const quoteNumber =
  quotes.find((row) => row.party_name === customer)?.number ??
  quotes[0]?.number;
if (!quoteNumber) throw new Error('No quote created.');
acc(['quote', 'accept', '--company', 'LAC', '--number', quoteNumber]);
const invoiceOutput = acc([
  'invoice',
  'issue',
  '--company',
  'LAC',
  '--quote',
  quoteNumber,
  '--date',
  '2026-12-04',
  '--due',
  '2027-01-03',
]);
const invoiceNumber =
  invoiceOutput.match(/INV-\d{8}-\d{3}-\d{2}/)?.[0] ?? '';
if (!invoiceNumber) throw new Error('No invoice created.');

const renewalAdd = JSON.parse(
  acc([
    'renewal',
    'add',
    '--company',
    'LAC',
    '--type',
    'br',
    '--expiry',
    expiry,
    '--name',
    `QA Round ${round} Ltd`,
    '--group-jid',
    groupJid,
    '--account',
    'test01',
    '--json',
  ]),
);
const renewalId = renewalAdd.renewal.id;
const renewalAdd2 = JSON.parse(
  acc([
    'renewal',
    'add',
    '--company',
    'LAC',
    '--type',
    'br',
    '--expiry',
    `2027-0${round}-20`,
    '--name',
    `QA Round ${round} Cancel Ltd`,
    '--group-jid',
    groupJid,
    '--account',
    'test01',
    '--json',
  ]),
);
const renewalCancelId = renewalAdd2.renewal.id;

fs.writeFileSync(
  path.join(stateDir, 'recurring.json'),
  JSON.stringify(
    {
      [`rec_qa_${round}`]: {
        id: `rec_qa_${round}`,
        company: 'LAC',
        target: groupJid,
        groupId: groupJid,
        dmSubscribers: [],
        accountId: 'test01',
        templateQuote: quoteNumber,
        customer,
        totalCents: Number(price) * Number(qty) * 100,
        frequency,
        time: '09:00',
        dueDays: 30,
        day: 1,
        weekday: 1,
        month: 3,
        status: 'active',
        createdAt: new Date().toISOString(),
        lastRunPeriod: null,
        lastRunAt: null,
        lastQuote: null,
        lastInvoice: null,
        lastError: null,
        retryAfter: 0,
      },
    },
    null,
    2,
  ),
  { mode: 0o600 },
);

// Seed one upload item without OCR so /file and friends have a batch.
const { paths } = await import(
  `file://${PROJECT}/src/config.ts`
);
const { openDatabase } = await import(
  `file://${PROJECT}/src/db/connection.ts`
);
const { companyDbPath } = await import(
  `file://${PROJECT}/src/lib/paths.ts`
);
const { getCompanyByCode } = await import(
  `file://${PROJECT}/src/repositories/platform-repo.ts`
);
const { intakeUpload } = await import(
  `file://${PROJECT}/src/services/upload-intake.ts`
);
const platformDb = openDatabase(paths.platformDb);
const company = getCompanyByCode(platformDb, 'LAC');
if (!company) throw new Error('LAC missing in temp project');
const companyDb = openDatabase(companyDbPath(paths.root, 'LAC'));
const fakeOcr = (reference, amountCents) => async () => ({
  extraction: {
    document_type: 'bank_transfer_receipt',
    company_name: customer,
    quote_number: null,
    invoice_number: null,
    amount_cents: amountCents,
    currency: 'HKD',
    payment_date: '2026-12-04',
    payer: customer,
    payee: 'LAC',
    bank_reference: reference,
    confidence: 0.95,
    warnings: [],
  },
  visionText: 'QA fake OCR',
  tesseractText: 'QA fake OCR',
  model: 'fake',
});
const filedIntake = await intakeUpload({
  db: companyDb,
  paths,
  company,
  groupJid,
  accountId: 'test01',
  uploaderExternalId: '7297166258329',
  uploaderPhone: '+7297166258329',
  sourceMessageId: `qa-filed-${round}`,
  imagePath: path.join(PROJECT, 'samples/phase3/receipt.pdf'),
  originalFilename: `QA Filed ${round}.pdf`,
  ocr: fakeOcr(`QA-FILED-${round}`, Number(price) * 100),
});
companyDb
  .prepare(
    `UPDATE upload_items
     SET status = 'filed', file_type = 'other',
         dropbox_path = ?, filed_by = 'qa', filed_at = ?
     WHERE id = ?`,
  )
  .run(
    `/companies/LAC/other/2026/12/QA-Filed-${round}.pdf`,
    new Date().toISOString(),
    filedIntake.itemId,
  );
companyDb
  .prepare(
    `UPDATE upload_batches
     SET status = 'filed', filed_at = ?, filed_by = 'qa'
     WHERE id = ?`,
  )
  .run(new Date().toISOString(), filedIntake.batchId);
await intakeUpload({
  db: companyDb,
  paths,
  company,
  groupJid,
  accountId: 'test01',
  uploaderExternalId: '7297166258329',
  uploaderPhone: '+7297166258329',
  sourceMessageId: `qa-upload-${round}`,
  imagePath: path.join(PROJECT, 'samples/phase3/invoice.pdf'),
  originalFilename: `QA Pending ${round}.pdf`,
  ocr: fakeOcr(`QA-PENDING-${round}`, Number(price) * 100 + 1),
});
companyDb.close();
platformDb.close();

const plugin = (
  await import(
    `file://${PROJECT}/src/bridge/router/index.mjs`
  )
).default;
const handlers = new Map();
plugin.register({
  on(name, fn) {
    handlers.set(name, fn);
    return () => {};
  },
  registerCommand() {},
});
for (const key of [
  'lobster.accounting.recurringTimer',
  'lobster.accounting.renewalTimer',
]) {
  const timer = globalThis[Symbol.for(key)];
  if (timer) clearInterval(timer);
}
const hook = handlers.get('before_dispatch');
if (!hook) throw new Error('before_dispatch not registered');

let messageSeq = 0;
function eventFor(text, group) {
  const senderId = `${owner}@s.whatsapp.net`;
  const chatId = group ? groupJid : senderId;
  const sessionKey = group
    ? `whatsapp:group:${groupJid}:${senderId}`
    : `whatsapp:dm:${chatId}`;
  messageSeq += 1;
  return {
    messageId: `qa-msg-${round}-${messageSeq}`,
    content: text,
    body: text,
    cleanedBody: text,
    senderId,
    senderPhone: owner,
    chatId,
    isGroup: group,
    sessionKey,
    accountId: 'test01',
    channel: 'whatsapp',
    mediaType: '',
    media: [],
    originalMedia: [],
  };
}

const results = [];
async function run(label, text, group = false) {
  const event = eventFor(text, group);
  const ctx = {
    accountId: 'test01',
    channelId: 'whatsapp',
    channel: 'whatsapp',
    conversationId: event.chatId,
    senderId: event.senderId,
    senderPhone: event.senderPhone,
    sessionKey: event.sessionKey,
    messageId: event.messageId,
  };
  try {
    const result = await hook(event, ctx);
    const reply =
      result?.text ?? result?.reply?.text ?? '';
    results.push({
      label,
      group,
      command: text,
      handled: result?.handled ?? null,
      reply: String(reply).slice(0, 220),
      error: null,
    });
  } catch (error) {
    results.push({
      label,
      group,
      command: text,
      handled: null,
      reply: '',
      error:
        error instanceof Error ? error.message : String(error),
    });
  }
}

// DM commands
await run('help', '/help');
await run('myid', '/myid');
await run('company-list', '/company list');
await run('company-tenants', '/company tenants');
await run('company-current', '/company current');
await run('company-show', '/company LAC show');
await run('company-bank-show', '/company LAC bank show');
await run('company-number-show', '/company LAC number show');
await run('accounts', '/accounts');
await run('party-list', '/party list');
await run('party-suppliers', '/party list supplier');
await run('quote-list', '/quote list');
await run('quote-show', `/quote show ${quoteNumber}`);
await run('invoice-list', '/invoice list');
await run('invoice-show', `/invoice show ${invoiceNumber}`);
await run('invoice-plan', `/invoice plan ${quoteNumber}`);
await run('bill-list', '/bill list');
await run('payment-list', '/payment list');
await run('journal-list', '/journal list 2026-12');
await run('credit-note-list', '/credit-note list');
await run('opening-show', '/opening show 2026');
await run('report-tb', '/report trial-balance');
await run('report-pnl', '/report pnl 2026-12');
await run('report-bs', '/report balance-sheet');
await run('report-ar', '/report ar-aging');
await run('report-ap', '/report ap-aging');
await run('report-cashbook', '/report cashbook 2026-12');
await run('report-journal', '/report journal 2026-12');
await run('month-list', '/month list');
await run('month-check', '/month check 2026-12');
await run('year-list', '/year list');
await run('year-show', '/year show 2026');
await run('audit-list', '/audit list');
await run('bank-adapters', '/bank adapters');
await run('bank-list', '/bank list 2026-12');
await run('bank-recon', '/bank reconciliation 2026-12');
await run('user-list', '/user list');
await run('user-invites', '/user invites');
await run('dropbox-status', '/dropbox status');
await run('dropbox-backups', '/dropbox backups');
await run('dropbox-platform-backups', '/dropbox platform-backups');
await run('tenant', '/tenant');
await run('tenant-list', '/tenant list');
await run('status', '/status');
await run('monitor', '/monitor');
await run('remind-list-empty', '/remind list');
await run('remind-add', `/remind ${expiry} 10:00 QA round ${round} meeting`);
await run('remind-list', '/remind list');
await run('remind-del', '/remind Del 1');
await run('remind-everyday', '/remind everyday 09:00 QA water');
await run('remind-weekly', '/remind weekly 週一 09:30 QA weekly');
await run('remind-monthly', '/remind monthly 1號 10:00 QA rent');
await run('remind-news', '/remind news 08:00 QA news');
await run('remind-list-2', '/remind list');
await run('renewal-list', '/renewal list');
await run('renewal-add', `/renewal add BR 2027-0${round}-25 QA Bot Round ${round}`);
await run('renewal-list-2', '/renewal list');
await run('renewal-done', `/renewal done ${renewalId}`);
await run('renewal-cancel', `/renewal cancel ${renewalCancelId}`);
await run('recurring-list', '/recurring list');
await run('files', '/files');
await run('files-filed', '/files filed');
await run('files-filed-all', '/files filed all');
await run('ocr', '/ocr');
await run('get-missing', '/get NOFILE');
await run('find-missing', '/find NOFILE');
await run('zip-missing', '/zip NOFILE');
await run('tree', '/tree');
await run('tree-sub', '/tree other');
await run('sendme-usage', '/sendme');
await run('sendme-missing', '/sendme QA-MISSING');
await run('bankfile', '/bankfile 2026-12');
await run('acc-company', '/acc company current');
await run('accept-bad', '/accept QA-BAD-CODE');
await run('admin-add', `/admin +1555000${round}000`);
await run('list-access', '/list');
await run('unadmin', `/unadmin +1555000${round}000`);
await run('allow', `/allow +1555000${round}000`);
await run('remove', `/remove +1555000${round}000`);
await run('ban', `/ban +1555000${round}000`);
await run('unban', `/unban +1555000${round}000`);
await run(
  'quote-create',
  `/quote "${customer}" QA-Service ${price} ${qty}`,
);
await run('quote-pdf', `/quote ${quoteNumber}`);
await run('invoice-preview', `/invoice ${quoteNumber}`);
await run('invoice-pdf', `/invoice ${invoiceNumber}`);
await run('receipt-pdf', `/receipt ${invoiceNumber}`);
await run('receipt-usage', '/receipt');
await run('company-rename', `/company LAC rename QA Round ${round} Co`);
await run(
  'company-number-set',
  `/company LAC number set 00${round}`,
);
await run(
  'company-bank-set',
  `/company LAC bank set --bank-name HSBC --account-name "QA Round ${round} Co" --account-number 999-${round} --fps-id FPS${round}`,
);
await run('company-bank-show-2', '/company LAC bank show');
await run('company-list-2', '/company list');
await run(
  'tenant-invite',
  `/tenant invite client +1555${round}000001`,
);
await run(
  'tenant-role',
  `/tenant role set +1555${round}000001 viewer`,
);
await run('recurring-dm', '/recurring dm on');
await run('renewal-done-second', `/renewal done ${renewalCancelId}`);

// Group commands
await run('group-show', '/group show', true);
await run('group-find', '/group find', true);
await run('group-bind', '/group bind LAC', true);
await run(
  'recurring-create',
  '/recurring create monthly 1 09:00',
  true,
);
await run(
  'recurring-run',
  `/recurring run rec_qa_${round} force`,
  true,
);
await run(
  'recurring-pause',
  `/recurring pause rec_qa_${round}`,
  true,
);
await run(
  'recurring-resume',
  `/recurring resume rec_qa_${round}`,
  true,
);
await run(
  'recurring-group',
  `/recurring group rec_qa_${round}`,
  true,
);
await run('files-filed-group', '/files filed', true);
await run('file-list', '/file list', true);
await run('file-prepare', '/file other', true);
await run('edit-item', `/edit 1 amount=${price} date=2026-12-04`, true);
await run('match-item', `/match 1 ${invoiceNumber}`, true);
await run('confirm-item', '/confirm 1', true);
await run('skip-item', '/skip 1', true);
await run('file-list-after', '/file list', true);
await run('group-invite', `/group invite https://chat.whatsapp.com/QAR${round}`, true);
await run(
  'tenant-invite-group',
  `/tenant invite client +1555${round}000002`,
  true,
);
await run('group-closeall', '/closeall', true);
await run('group-allow-all', '/allow all', true);
await run('group-addgroup', '/addgroup', true);
await run('group-ungroup', '/ungroup', true);
await run('tree-group', '/tree', true);
await run('sendme-group', '/sendme QA-MISSING', true);
await run('recurring-list-2', '/recurring list');
await run(
  'recurring-delete',
  `/recurring delete rec_qa_${round}`,
  true,
);
await run('leave-group', '/leave', true);

const failures = results.filter(
  (result) => result.error || !result.handled,
);
console.log(
  JSON.stringify(
    {
      round,
      total: results.length,
      failures: failures.length,
      failed: failures,
    },
    null,
    2,
  ),
);
fs.rmSync(root, { recursive: true, force: true });
process.exit(failures.length ? 1 : 0);
