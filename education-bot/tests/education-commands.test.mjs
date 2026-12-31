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

test('education command handler: role gating and cloud-only writes', async () => {
  const calls = [];
  const commands = createEducationCommands({
    runAcc: async (args) => {
      calls.push(args);
      return {};
    },
    sendWhatsAppMedia: async () => {},
    sendWhatsAppText: async () => {},
    chatTarget: () => '+85298765432',
    currentCompanyCode: async () => 'TEST01',
    log: () => {},
    DEFAULT_ACCOUNT_ID: 'test01',
  });

  const denied = await commands.handleEducationCommand('/education generate 2026-11', {}, {}, {
    company: 'TEST01',
    reportReader: true,
  });
  assert.match(denied.text, /⛔/);
  assert.equal(calls.length, 0);

  const prev = {
    url: process.env.EDUCATION_CLOUD_URL,
    key: process.env.EDUCATION_CLOUD_KEY_ID,
    secret: process.env.EDUCATION_CLOUD_SECRET,
  };
  delete process.env.EDUCATION_CLOUD_URL;
  delete process.env.EDUCATION_CLOUD_KEY_ID;
  delete process.env.EDUCATION_CLOUD_SECRET;
  const noCloud = await commands.handleEducationCommand('/education list 2026-11', {}, {}, {
    company: 'TEST01',
    reportReader: true,
  });
  assert.match(noCloud.text, /EDUCATION_CLOUD/);
  assert.equal(calls.length, 0);
  if (prev.url) process.env.EDUCATION_CLOUD_URL = prev.url;
  if (prev.key) process.env.EDUCATION_CLOUD_KEY_ID = prev.key;
  if (prev.secret) process.env.EDUCATION_CLOUD_SECRET = prev.secret;
});

test('education receipt caption detection', () => {
  assert.equal(isEducationReceiptCaption('學費收據'), true);
  assert.equal(isEducationReceiptCaption('收據核對'), true);
  assert.equal(isEducationReceiptCaption('過數紙'), true);
  assert.equal(isEducationReceiptCaption('入貨'), false);
});
