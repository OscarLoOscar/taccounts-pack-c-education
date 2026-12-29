import test from 'node:test';
import assert from 'node:assert/strict';
import { mimeForFile } from '../src/bridge/baileys.ts';

test('maps WhatsApp document and image file types', () => {
  assert.equal(mimeForFile('invoice.pdf'), 'application/pdf');
  assert.equal(mimeForFile('receipt.JPG'), 'image/jpeg');
  assert.equal(mimeForFile('receipt.jpeg'), 'image/jpeg');
  assert.equal(mimeForFile('receipt.png'), 'image/png');
  assert.equal(mimeForFile('statement.csv'), 'text/csv');
  assert.equal(mimeForFile('statement.xlsx'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.equal(mimeForFile('files.zip'), 'application/zip');
  assert.equal(mimeForFile('unknown.bin'), 'application/octet-stream');
});
