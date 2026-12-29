import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createGoodsReceiptCommands,
  goodsReceiptSummaryText,
  isGoodsReceiptCaption,
  isGoodsReceiptCorrection,
} from '../src/bridge/router/lib/goods-receipt-commands.mjs';

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

function makeHarness(handlers = {}) {
  let state = null;
  const calls = [];
  let clock = 1_000_000;
  const commands = createGoodsReceiptCommands({
    async runAcc(args) {
      calls.push(args);
      const key = `${args[0]} ${args[1]}`;
      const handler =
        handlers[key] ??
        handlers[args[0]] ??
        (key === 'goods-receipt intake'
          ? () => ({
              status: 'awaiting_confirm',
              receipt: DRAFT_DETAIL,
              summaryText: goodsReceiptSummaryText(DRAFT_DETAIL),
              model: 'qwen3-vl:8b-instruct',
            })
          : undefined);
      if (typeof handler === 'function') return handler(args);
      throw new Error(`unexpected acc call: ${args.join(' ')}`);
    },
    getState: () => state,
    setState: (next) => {
      state = next;
    },
    clearState: () => {
      state = null;
    },
    log: () => {},
    errorMessage: (error) => (error instanceof Error ? error.message : String(error)),
    now: () => clock,
    maxAgeMs: 15 * 60 * 1000,
    advance: (ms) => {
      clock += ms;
    },
  });
  return {
    commands,
    calls,
    getState: () => state,
    advanceClock: (ms) => {
      clock += ms;
    },
  };
}

const DRAFT_DETAIL = {
  receipt: {
    id: 'grn_1',
    number: null,
    status: 'draft',
    received_date: '2026-10-31',
    supplier_name_text: null,
    total_qty: 22,
    total_cents: 29400,
  },
  supplier: null,
  items: [
    { line_no: 1, ai_text: '牛腱肉', qty: 8, unit: '盒', unit_cost_cents: 2300, amount_cents: 18400 },
    { line_no: 2, ai_text: '牛高膏', qty: 6, unit: '盒', unit_cost_cents: 0, amount_cents: 0 },
    { line_no: 3, ai_text: '爽肉', qty: 4, unit: 'kg', unit_cost_cents: 1500, amount_cents: 6000 },
    { line_no: 4, ai_text: '美國肥牛片', qty: 4, unit: 'kg', unit_cost_cents: 1250, amount_cents: 5000 },
  ],
};

const POSTED_DETAIL = {
  ...DRAFT_DETAIL,
  receipt: {
    ...DRAFT_DETAIL.receipt,
    number: 'HKCN0001/26',
    status: 'posted',
    supplier_name_text: 'Ec trading',
  },
  supplier: { id: 'pty_1', name: 'Ec trading' },
  bill: { id: 'bill_1', number: 'BILL-20261031-01', total_cents: 29400 },
  journal: { id: 'je_1', entry_no: 'JE-20261031-0001' },
};

test('goods receipt caption and correction detection', () => {
  assert.equal(isGoodsReceiptCaption('入貨'), true);
  assert.equal(isGoodsReceiptCaption('入貨 睇下'), true);
  assert.equal(isGoodsReceiptCaption('/入貨'), true);
  assert.equal(isGoodsReceiptCaption('入倉'), true);
  assert.equal(isGoodsReceiptCaption('入庫'), true);
  assert.equal(isGoodsReceiptCaption('收據'), false);
  assert.equal(isGoodsReceiptCaption(''), false);

  assert.equal(isGoodsReceiptCorrection('修改'), true);
  assert.equal(isGoodsReceiptCorrection('修改 / 牛腱肉 8盒'), true);
  assert.equal(isGoodsReceiptCorrection('更正 牛腱肉 8盒'), true);
  assert.equal(isGoodsReceiptCorrection('入貨修改 牛腱肉 8盒'), true);
  assert.equal(isGoodsReceiptCorrection('你好'), false);
});

test('summary card matches the demo wording', () => {
  const text = goodsReceiptSummaryText(DRAFT_DETAIL);
  assert.equal(
    text,
    [
      '供應商: ',
      '入倉日期: 2026-10-31',
      '產品信息:',
      '牛腱肉 8盒',
      '牛高膏 6盒',
      '爽肉 4kg',
      '美國肥牛片 4kg',
      '',
      '請確認信息是否正確，正確回覆 yes，非正確請按照模板重新修改發送，謝謝您的配合',
    ].join('\n'),
  );
});

test('photo → summary → YES → 供應商 → confirm → PDF, then state clears', async () => {
  const h = makeHarness({
    'goods-receipt intake': () => ({
      status: 'awaiting_confirm',
      receipt: DRAFT_DETAIL,
      summaryText: goodsReceiptSummaryText(DRAFT_DETAIL),
      model: 'qwen3-vl:8b-instruct',
    }),
    'goods-receipt show': () => DRAFT_DETAIL,
    'goods-receipt confirm': (args) => {
      assert.equal(args[args.indexOf('--supplier') + 1], 'Ec trading');
      return POSTED_DETAIL;
    },
    'goods-receipt pdf': () => ({
      pdfPath: '/tmp/project/companies/TEST01/exports/goods-receipts/HKCN0001-26/x.pdf',
    }),
  });

  const photo = await h.commands.handlePhoto({
    company: 'TEST01',
    imagePath: '/tmp/inbound/photo.jpg',
    messageId: 'msg-1',
    target: '85260000001@s.whatsapp.net',
  });
  assert.equal(photo.handled, true);
  assert.match(photo.text, /請確認信息是否正確/);
  assert.match(photo.text, /美國肥牛片 4kg/);
  assert.equal(h.getState().stage, 'awaiting_yes');
  assert.equal(h.getState().receiptId, 'grn_1');
  const intakeCall = h.calls.find((args) => args[0] === 'goods-receipt' && args[1] === 'intake');
  assert.equal(intakeCall[intakeCall.indexOf('--file') + 1], '/tmp/inbound/photo.jpg');
  assert.equal(intakeCall[intakeCall.indexOf('--source') + 1], 'whatsapp');

  // Wrong chat target: ignored (no state leak across chats).
  const otherChat = await h.commands.handlePendingText({
    body: 'yes',
    target: '85260000002@s.whatsapp.net',
  });
  assert.equal(otherChat.handled, false);

  const yes = await h.commands.handlePendingText({
    body: 'Yes',
    target: '85260000001@s.whatsapp.net',
  });
  assert.equal(yes.handled, true);
  assert.equal(yes.text, '供應商');
  assert.equal(h.getState().stage, 'awaiting_supplier');

  const confirmed = await h.commands.handlePendingText({
    body: 'Ec trading',
    target: '85260000001@s.whatsapp.net',
  });
  assert.equal(confirmed.handled, true);
  assert.match(confirmed.text, /已確認入貨 HKCN0001\/26/);
  assert.match(confirmed.text, /供應商：Ec trading/);
  assert.match(confirmed.text, /22 件/);
  assert.match(confirmed.text, /\$294\.00/);
  assert.match(confirmed.text, /供應商帳單：BILL-20261031-01/);
  assert.match(confirmed.text, /Dr 存貨 \/ Cr 應付/);
  assert.match(confirmed.text, /HKCN0001-26\/x\.pdf/);
  assert.equal(h.getState(), null);
});

test('YES with supplier already on the draft confirms immediately', async () => {
  const withSupplier = {
    ...DRAFT_DETAIL,
    receipt: { ...DRAFT_DETAIL.receipt, supplier_name_text: 'Ec trading' },
  };
  const h = makeHarness({
    'goods-receipt show': () => withSupplier,
    'goods-receipt confirm': () => POSTED_DETAIL,
    'goods-receipt pdf': () => ({ pdfPath: '/tmp/x.pdf' }),
  });
  await h.commands.handlePhoto({
    company: 'TEST01',
    imagePath: '/tmp/a.jpg',
    target: 't1',
  });
  const res = await h.commands.handlePendingText({ body: 'yes', target: 't1' });
  assert.match(res.text, /已確認入貨 HKCN0001\/26/);
  assert.equal(h.getState(), null);
});

test('correction template updates the draft and keeps awaiting YES', async () => {
  const corrected = {
    ...DRAFT_DETAIL,
    items: [
      { ai_text: '牛腱肉', qty: 2, unit: '箱' },
      { ai_text: '美國肥牛片', qty: 2, unit: 'kg' },
    ],
  };
  const h = makeHarness({
    'goods-receipt correct': (args) => {
      assert.match(args[args.indexOf('--text') + 1], /^修改/);
      return corrected;
    },
  });
  await h.commands.handlePhoto({
    company: 'TEST01',
    imagePath: '/tmp/a.jpg',
    target: 't1',
  });
  const res = await h.commands.handlePendingText({
    body: '修改 / 牛腱肉 2箱 / 美國肥牛片 2kg / 日期 2026-10-31',
    target: 't1',
  });
  assert.equal(res.handled, true);
  assert.match(res.text, /牛腱肉 2箱/);
  assert.match(res.text, /請確認信息是否正確/);
  assert.equal(h.getState().stage, 'awaiting_yes');
});

test('unrelated text re-prompts; confirm failure keeps draft; OCR unavailable reminds', async () => {
  const h = makeHarness({
    'goods-receipt intake': () => ({
      status: 'ocr_unavailable',
      message: 'AI 辨識暫時停用：此電腦未偵測到 Ollama（qwen3-vl:8b-instruct）。',
    }),
  });
  const unavailable = await h.commands.handlePhoto({
    company: 'TEST01',
    imagePath: '/tmp/a.jpg',
    target: 't1',
  });
  assert.match(unavailable.text, /^⚠️ AI 辨識暫時停用/);
  assert.match(unavailable.text, /qwen3-vl:8b-instruct/);
  assert.equal(h.getState(), null);

  const h2 = makeHarness({
    'goods-receipt show': () => DRAFT_DETAIL,
    'goods-receipt confirm': () => {
      throw new Error('unresolved product match or unit conversion on line 1');
    },
  });
  await h2.commands.handlePhoto({
    company: 'TEST01',
    imagePath: '/tmp/a.jpg',
    target: 't1',
  });
  const prompt = await h2.commands.handlePendingText({
    body: '唔該幫我睇下',
    target: 't1',
  });
  assert.match(prompt.text, /請回覆 yes 確認/);

  await h2.commands.handlePendingText({ body: 'yes', target: 't1' });
  const failed = await h2.commands.handlePendingText({
    body: 'Ec trading',
    target: 't1',
  });
  assert.match(failed.text, /^⚠️ 未能確認入貨/);
  assert.match(failed.text, /unresolved product match/);
  assert.equal(h2.getState().stage, 'awaiting_yes');

  // Expired state is discarded.
  h2.advanceClock(16 * 60 * 1000);
  const expired = await h2.commands.handlePendingText({
    body: 'yes',
    target: 't1',
  });
  assert.equal(expired.handled, false);
  assert.equal(h2.getState(), null);
});

test('router: 入貨 photo hooks → YES → supplier → confirm reply with PDF path', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-grn-router-'));
  const bridgeHome = path.join(root, 'bridge');
  const projectRoot = path.join(root, 'project');
  const fixtures = path.join(root, 'fixtures');
  const inboundDir = path.join(bridgeHome, 'media', 'inbound');
  fs.mkdirSync(fixtures, { recursive: true });
  fs.mkdirSync(inboundDir, { recursive: true });
  fs.mkdirSync(path.join(projectRoot, 'bin'), { recursive: true });

  const photoPath = path.join(inboundDir, 'note.jpg');
  fs.writeFileSync(photoPath, Buffer.from('fake-jpeg'));
  const pdfPath = path.join(
    projectRoot,
    'companies',
    'TEST01',
    'exports',
    'goods-receipts',
    'HKCN0001-26',
    'note.pdf',
  );
  fs.mkdirSync(path.dirname(pdfPath), { recursive: true });
  fs.writeFileSync(pdfPath, '%PDF-1.4 fake');

  fs.writeFileSync(path.join(fixtures, 'company.json'), JSON.stringify({
    company: { code: 'TEST01' },
    activeCode: 'TEST01',
  }));
  fs.writeFileSync(
    path.join(fixtures, 'intake.json'),
    JSON.stringify({
      status: 'awaiting_confirm',
      receipt: DRAFT_DETAIL,
      summaryText: goodsReceiptSummaryText(DRAFT_DETAIL),
      model: 'qwen3-vl:8b-instruct',
    }),
  );
  fs.writeFileSync(path.join(fixtures, 'show.json'), JSON.stringify(DRAFT_DETAIL));
  fs.writeFileSync(path.join(fixtures, 'confirm.json'), JSON.stringify(POSTED_DETAIL));
  fs.writeFileSync(path.join(fixtures, 'pdf.json'), JSON.stringify({ pdfPath }));

  const fakeAcc = path.join(root, 'fake-acc.sh');
  fs.writeFileSync(
    fakeAcc,
    `#!/bin/sh
case "$*" in
  *"goods-receipt intake"*) cat "${fixtures}/intake.json" ;;
  *"goods-receipt show"*) cat "${fixtures}/show.json" ;;
  *"goods-receipt confirm"*) cat "${fixtures}/confirm.json" ;;
  *"goods-receipt pdf"*) cat "${fixtures}/pdf.json" ;;
  *"company current"*) cat "${fixtures}/company.json" ;;
  *) echo '{}' ;;
esac
`,
    { mode: 0o755 },
  );

  const previousEnv = { ...process.env };
  process.env.LOBSTER_BRIDGE_HOME = bridgeHome;
  process.env.LOBSTER_PROJECT_ROOT = projectRoot;
  process.env.LOBSTER_ACC = fakeAcc;
  process.env.LOBSTER_OWNER_PHONE = '+85299990000';
  process.env.LOBSTER_WA_ACCOUNT = 'test01';
  process.env.LOBSTER_DEFAULT_COMPANY = 'TEST01';

  try {
    const mod = await import('../src/bridge/router/index.mjs');
    const hooks = new Map();
    const api = {
      on(name, fn) {
        hooks.set(name, fn);
      },
      registerCommand() {},
    };
    mod.default.register(api);
    const beforeDispatch = hooks.get('before_dispatch');
    const beforeAgentReply = hooks.get('before_agent_reply');
    assert.ok(beforeDispatch);
    assert.ok(beforeAgentReply);

    const chatId = '85260000001@s.whatsapp.net';
    const ctx = () => ({
      accountId: 'test01',
      channelId: 'whatsapp',
      channel: 'whatsapp',
      conversationId: chatId,
      senderId: '85299990000',
      senderPhone: '+85299990000',
      senderIsOwner: true,
      sessionKey: `dm:+85299990000`,
    });
    const event = (text, extra = {}) => ({
      messageId: `msg-${text}`,
      content: text,
      body: text,
      cleanedBody: text,
      senderId: '85299990000',
      senderPhone: '+85299990000',
      chatId,
      isGroup: false,
      sessionKey: 'dm:+85299990000',
      accountId: 'test01',
      channel: 'whatsapp',
      mediaType: '',
      media: [],
      originalMedia: [],
      ...extra,
    });
    const stateFile = path.join(bridgeHome, 'accounting', 'goods-receipt-state.json');

    // 1. Photo with caption 入貨 in DM.
    const photoEvent = event('入貨', {
      messageId: 'msg-photo',
      mediaType: 'image/jpeg',
      media: [{ kind: 'image', path: photoPath, contentType: 'image/jpeg' }],
      originalMedia: [{ kind: 'image', path: photoPath, contentType: 'image/jpeg' }],
    });
    const pre = await beforeDispatch(photoEvent, ctx());
    assert.ok(!pre || pre.handled !== true || !pre.text, `before_dispatch must not swallow the 入貨 photo: ${JSON.stringify(pre)}`);
    const photoRes = await beforeAgentReply(photoEvent, ctx());
    assert.equal(photoRes?.handled, true);
    assert.match(photoRes.reply.text, /請確認信息是否正確/);
    assert.match(photoRes.reply.text, /牛腱肉 8盒/);
    assert.ok(fs.existsSync(stateFile));
    assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).stage, 'awaiting_yes');

    // 2. YES passes through before_dispatch and asks for supplier.
    const yesEvent = event('Yes');
    const preYes = await beforeDispatch(yesEvent, ctx());
    assert.ok(!preYes || preYes.handled !== true || !preYes.text, `before_dispatch must not swallow YES while a goods receipt is pending: ${JSON.stringify(preYes)}`);
    const yesRes = await beforeAgentReply(yesEvent, ctx());
    assert.equal(yesRes?.reply?.text, '供應商');
    assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).stage, 'awaiting_supplier');

    // 3. Supplier name confirms and returns the PDF path.
    const supplierEvent = event('Ec trading');
    const preSupplier = await beforeDispatch(supplierEvent, ctx());
    assert.ok(!preSupplier || preSupplier.handled !== true || !preSupplier.text, `before_dispatch must not swallow supplier text while pending: ${JSON.stringify(preSupplier)}`);
    const supplierRes = await beforeAgentReply(supplierEvent, ctx());
    assert.match(supplierRes?.reply?.text ?? '', /已確認入貨 HKCN0001\/26/);
    assert.match(supplierRes.reply.text, /供應商帳單：BILL-20261031-01/);
    assert.ok(supplierRes.reply.text.includes(pdfPath));
    assert.equal(fs.existsSync(stateFile), false);

    // 4. After completion ordinary text is no longer captured by the flow.
    const plain = await beforeAgentReply(event('Ec trading'), ctx());
    assert.equal(plain, undefined);
  } finally {
    process.env = previousEnv;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
