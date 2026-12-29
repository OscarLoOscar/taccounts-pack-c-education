import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCommandText } from '../src/bridge/router/lib/command-names.mjs';
import {
  createEducationCommands,
  isEducationReceiptCaption,
} from '../src/bridge/router/lib/education-commands.mjs';

test('normalises Chinese education commands into canonical education vocabulary', () => {
  const cases = [
    ['/學費', '/education list'],
    ['/學費 清單', '/education list'],
    ['/學費 清單 2026-11', '/education list 2026-11'],
    ['/學費 出單 2026-11', '/education generate 2026-11'],
    ['/學費單 產生 2026-11', '/education generate 2026-11'],
    ['/學費 睇 INV-20261101-001-01', '/education show INV-20261101-001-01'],
    ['/學費 催繳', '/education overdue'],
    ['/催繳', '/education overdue'],
    ['/催繳 排隊', '/education remind'],
    ['/收據核對 清單', '/education receipt-list'],
    ['/收據核對 確認 tinr_1', '/education receipt-confirm tinr_1'],
    ['/收據核對 拒絕 tinr_1', '/education receipt-reject tinr_1'],
    ['/收據核對 配單 tinr_1 INV-1', '/education receipt-attach tinr_1 INV-1'],
    ['/收據核對 /tmp/receipt.png', '/education receipt /tmp/receipt.png'],
    ['/點名 統計 STU-0001', '/education attendance-summary STU-0001'],
    ['/點名 清單', '/education attendance-list'],
    [
      '/點名 CLS-001 2026-11-02 STU-0001:present',
      '/education attendance CLS-001 2026-11-02 STU-0001:present',
    ],
    ['/請假 ENR-1 2026-11-02 病假', '/education leave ENR-1 2026-11-02 病假'],
    [
      '/補堂 安排 ENR-1 2026-11-02 2026-11-05',
      '/education makeup-schedule ENR-1 2026-11-02 2026-11-05',
    ],
    ['/補堂 清單', '/education makeup-list'],
    ['/補堂 完成 mkp_1', '/education makeup-complete mkp_1'],
    ['/家長對帳單 STU-0001 2026-11', '/education statement STU-0001 2026-11'],
    ['/時間表 CLS-001', '/education timetable CLS-001'],
    ['/學生 清單', '/education student-list'],
    ['/學生 新增 陳小明 陳大文 98765432', '/education student-add 陳小明 陳大文 98765432'],
    ['/課程 清單', '/education course-list'],
    ['/課程 新增 英文班 1200', '/education course-add 英文班 1200'],
    ['/班別 清單', '/education class-list'],
    ['/班別 新增 CRS-001 P4A', '/education class-add CRS-001 P4A'],
    ['/導師 清單', '/education tutor-list'],
    ['/報讀 STU-0001 CRS-001 CLS-001', '/education enroll STU-0001 CRS-001 CLS-001'],
    ['/家長通知 清單', '/education notification-list'],
    ['/教育 上堂提醒 CLS-001 2026-11-09', '/education class-remind CLS-001 2026-11-09'],
    ['/教育 說明', '/education help'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(normalizeCommandText(input), expected, `input: ${input}`);
  }
});

function makeHarness(responder) {
  const calls = [];
  const media = [];
  const texts = [];
  const commands = createEducationCommands({
    runAcc: async (args) => {
      calls.push(args);
      return responder(args);
    },
    sendWhatsAppMedia: async (payload) => {
      media.push(payload);
    },
    sendWhatsAppText: async (payload) => {
      texts.push(payload);
    },
    chatTarget: () => '+85298765432',
    currentCompanyCode: async () => 'TEST01',
    log: () => {},
    errorMessage: (error) => (error instanceof Error ? error.message : String(error)),
    DEFAULT_ACCOUNT_ID: 'test01',
  });
  return { commands, calls, media, texts };
}

test('education command handler: role gating and canonical CLI calls', async () => {
  const calls = [];
  const commands = createEducationCommands({
    runAcc: async (args) => {
      calls.push(args);
      if (args[1] === 'tuition' && args[2] === 'list') {
        return {
          invoices: [
            {
              invoice_number: 'INV-20261101-001-01',
              student_name: 'Chan Siu Ming',
              course_name: 'English Grammar',
              period: '2026-11',
              status: 'issued',
              total_cents: 108000,
              balance_cents: 108000,
            },
          ],
          summary: { count: 1, totalOutstandingCents: 108000 },
        };
      }
      return {};
    },
    sendWhatsAppMedia: async () => {},
    sendWhatsAppText: async () => {},
    chatTarget: () => '+85298765432',
    currentCompanyCode: async () => 'TEST01',
    log: () => {},
    DEFAULT_ACCOUNT_ID: 'test01',
  });

  // Viewer / report reader can read, but cannot mutate.
  const read = await commands.handleEducationCommand('/education list 2026-11', {}, {}, {
    company: 'TEST01',
    reportReader: true,
  });
  assert.match(read.text, /INV-20261101-001-01/);
  assert.deepEqual(calls.at(-1), [
    'education',
    'tuition',
    'list',
    '--period',
    '2026-11',
    '--company',
    'TEST01',
    '--json',
  ]);

  const denied = await commands.handleEducationCommand('/education generate 2026-11', {}, {}, {
    company: 'TEST01',
    reportReader: true,
  });
  assert.match(denied.text, /⛔/);
  assert.equal(calls.length, 1);

  const deniedGroup = await commands.handleEducationCommand('/education list', {}, {}, {
    company: null,
    isGroup: true,
    accountingAdmin: true,
  });
  assert.match(deniedGroup.text, /未綁定公司/);
});

test('education command handler: receipt confirm, generate and PDF delivery', async () => {
  const { commands, calls, media } = makeHarness((args) => {
    if (args[1] === 'tuition' && args[2] === 'generate') {
      return {
        period: '2026-11',
        created: [
          {
            id: 'tin_1',
            invoice_number: 'INV-20261101-001-01',
            student_name: 'Chan Siu Ming',
            total_cents: 108000,
          },
        ],
        existing: [],
        errors: [],
        pdfPaths: [{ id: 'INV-20261101-001-01', pdf: '/tmp/INV.pdf' }],
      };
    }
    if (args[1] === 'receipt' && args[2] === 'confirm') {
      return {
        receipt: { id: 'tinr_1', status: 'confirmed' },
        paymentNumber: 'RCT-20261105-001-01',
        invoiceNumber: 'INV-20261101-001-01',
        receiptPdfPath: '/tmp/RCT.pdf',
      };
    }
    if (args[1] === 'receipt' && args[2] === 'ingest') {
      return {
        duplicate: false,
        receipt: {
          id: 'tinr_1',
          status: 'pending',
          amount_cents: 108000,
          payment_date: '2026-11-05',
          payer_name: 'Chan Tai Man',
          invoice_number: 'INV-20261101-001-01',
          match_method: 'name_amount',
        },
        match: { method: 'name_amount', confidence: 0.9 },
      };
    }
    return {};
  });

  const generated = await commands.handleEducationCommand(
    '/education generate 2026-11',
    { accountId: 'test01' },
    {},
    { company: 'TEST01', accountingAdmin: true },
  );
  assert.match(generated.text, /學費出單 2026-11/);
  assert.match(generated.text, /新出：1/);
  assert.equal(calls[0][0], 'education');
  assert.ok(calls[0].includes('--pdf'));
  assert.equal(media.length, 1);
  assert.equal(media[0].mediaPath, '/tmp/INV.pdf');
  assert.match(media[0].caption, /學費單 INV-20261101-001-01/);

  const photo = await commands.handleReceiptPhoto({
    company: 'TEST01',
    imagePath: '/tmp/receipt.png',
    target: '+85298765432',
    accountId: 'test01',
  });
  assert.match(photo.text, /收據核對/);
  assert.match(photo.text, /\/收據核對 確認 tinr_1/);
  assert.equal(calls[1][2], 'ingest');

  const confirmed = await commands.handleEducationCommand(
    '/education receipt-confirm tinr_1',
    { accountId: 'test01' },
    {},
    { company: 'TEST01', accountingAdmin: true },
  );
  assert.match(confirmed.text, /已確認收據 tinr_1/);
  assert.equal(calls[2][2], 'confirm');
  assert.ok(calls[2].includes('--pdf'));
  assert.equal(media.at(-1).mediaPath, '/tmp/RCT.pdf');

  assert.equal(isEducationReceiptCaption('學費收據'), true);
  assert.equal(isEducationReceiptCaption('收據核對'), true);
  assert.equal(isEducationReceiptCaption('入貨'), false);
});
