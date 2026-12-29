import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCommandText } from '../src/bridge/router/lib/command-names.mjs';

test('normalises Chinese document and upload commands', () => {
  assert.equal(
    normalizeCommandText('/報價 ABC Co. 服務 1@100'),
    '/quote ABC Co. 服務 1@100',
  );
  assert.equal(
    normalizeCommandText('/報價 接受 202011230000101'),
    '/quote accept 202011230000101',
  );
  assert.equal(
    normalizeCommandText('/報價 由發票 INV-20260101-001-01'),
    '/quote INV-20260101-001-01',
  );
  assert.equal(
    normalizeCommandText('/發票 預覽 202011230000101'),
    '/invoice plan 202011230000101',
  );
  assert.equal(normalizeCommandText('/收據 RCT-1'), '/receipt RCT-1');
  assert.equal(
    normalizeCommandText('/上載 7 收據'),
    '/file 7 receipt',
  );
  assert.equal(normalizeCommandText('/入數 1,3'), '/confirm 1,3');
  assert.equal(normalizeCommandText('/唔要 全部'), '/skip all');
  assert.equal(
    normalizeCommandText('/改 7 金額=30 到期日=2027-03-31'),
    '/edit 7 金額=30 到期日=2027-03-31',
  );
  assert.equal(
    normalizeCommandText('/配單 7 發票=INV-1'),
    '/match 7 invoice=INV-1',
  );
});

test('normalises Chinese query, report and admin commands', () => {
  assert.equal(
    normalizeCommandText('/報表 損益表 2026-11'),
    '/report pnl 2026-11',
  );
  assert.equal(
    normalizeCommandText('/月結 檢查 2026-11'),
    '/month check 2026-11',
  );
  assert.equal(
    normalizeCommandText('/年結 睇 2026'),
    '/year show 2026',
  );
  assert.equal(
    normalizeCommandText('/退款單 清單 未用'),
    '/credit-note list unapplied',
  );
  assert.equal(
    normalizeCommandText('/客戶供應商 清單 客戶'),
    '/party list customer',
  );
  assert.equal(
    normalizeCommandText('/對數 紀錄 2026-11'),
    '/bank list 2026-11',
  );
  assert.equal(
    normalizeCommandText('/對數 2026-11'),
    '/bank reconciliation 2026-11',
  );
  assert.equal(
    normalizeCommandText('/對數 匯出 2026-11'),
    '/bankfile 2026-11',
  );
  assert.equal(
    normalizeCommandText('/已歸檔 記錄 全部'),
    '/files filed all',
  );
  assert.equal(normalizeCommandText('/攞檔 最近發票'), '/get last invoice');
  assert.equal(
    normalizeCommandText('/續期 新增 商業登記 2027-03-31 ABC'),
    '/renewal add br 2027-03-31 ABC',
  );
  assert.equal(
    normalizeCommandText('/自動出單 新增 每月 1號 09:00'),
    '/recurring create monthly 1號 09:00',
  );
  assert.equal(
    normalizeCommandText('/提醒 每日 09:00 飲水'),
    '/remind everyday 09:00 飲水',
  );
  assert.equal(normalizeCommandText('/說明 全部'), '/help detail');
  assert.equal(normalizeCommandText('/我的資料'), '/myid');
  assert.equal(normalizeCommandText('/用戶 邀請'), '/user invites');
  assert.equal(
    normalizeCommandText('/管理員 新增 12345678'),
    '/admin 12345678',
  );
  assert.equal(
    normalizeCommandText('/管理員 移除 12345678'),
    '/unadmin 12345678',
  );
  assert.equal(normalizeCommandText('/授權 全部'), '/allow all');
  assert.equal(normalizeCommandText('/取消全部授權'), '/closeall');
  assert.equal(
    normalizeCommandText('/公司 ABC 銀行 設定 --銀行名 HSBC'),
    '/company ABC bank set --bank-name HSBC',
  );
  assert.equal(
    normalizeCommandText('/群組 職級 設定 66771933 管理員'),
    '/group role set 66771933 admin',
  );
  assert.equal(
    normalizeCommandText('/會計公司 職級 設定 98765432 平台管理員'),
    '/tenant role set 98765432 platform_admin',
  );
});

test('leaves ordinary messages and existing English commands unchanged', () => {
  assert.equal(normalizeCommandText('客戶你好'), '客戶你好');
  assert.equal(normalizeCommandText('quote list'), 'quote list');
  assert.equal(normalizeCommandText('/help detail'), '/help detail');
  assert.equal(normalizeCommandText('/file 1 receipt'), '/file 1 receipt');
});

test('preserves multi-line quote content and quoted arguments', () => {
  assert.equal(
    normalizeCommandText('/報價\n客戶: ABC\n項目: X | 1 | 100'),
    '/quote\n客戶: ABC\n項目: X | 1 | 100',
  );
  assert.equal(
    normalizeCommandText('/群組 綁定 "AA Co."'),
    '/group bind "AA Co."',
  );
});

test('normalises Chinese CLI command paths', async () => {
  const { chineseCliPath, translateCliArgs } = await import(
    '../src/cli/command-names.ts'
  );
  assert.deepEqual(translateCliArgs(['報價', '清單', '--company', 'LAC']), [
    'quote',
    'list',
    '--company',
    'LAC',
  ]);
  assert.deepEqual(
    translateCliArgs(['公司', 'ABC', '改名', 'New Name', '--json']),
    ['company', 'ABC', 'rename', 'New Name', '--json'],
  );
  assert.deepEqual(
    translateCliArgs([
      '公司',
      'ABC',
      '銀行',
      '設定',
      '--銀行名',
      'HSBC',
    ]),
    ['company', 'ABC', 'bank', 'set', '--bank-name', 'HSBC'],
  );
  assert.deepEqual(translateCliArgs(['報表', '試算表', '--json']), [
    'report',
    'trial-balance',
    '--json',
  ]);
  assert.deepEqual(translateCliArgs(['quote', 'list']), ['quote', 'list']);
  assert.equal(chineseCliPath('quote list'), '報價 清單');
  assert.equal(chineseCliPath('company bank set'), '公司 銀行 設定');
});
