import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { extractDocumentText } from '../src/ocr/document-text.ts';

test('extracts text from a .docx using textutil', async () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'lobster-docx-'),
  );
  try {
    const source = path.join(directory, 'source.txt');
    fs.writeFileSync(
      source,
      'Invoice INV-20261201-001-01\nAmount 1500\nABC Ltd',
    );
    const docx = path.join(directory, 'source.docx');
    execFileSync('/usr/bin/textutil', [
      '-convert',
      'docx',
      '-output',
      docx,
      source,
    ]);

    const result = await extractDocumentText(docx);
    assert.ok(result);
    assert.equal(result.source, 'textutil');
    assert.match(result.text, /INV-20261201-001-01/);
    assert.match(result.text, /ABC Ltd/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('extracts shared strings and cell values from an .xlsx', async () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'lobster-xlsx-'),
  );
  try {
    fs.mkdirSync(path.join(directory, 'xl', 'worksheets'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(directory, 'xl', 'sharedStrings.xml'),
      '<sst><si><t>Invoice No</t></si><si><t>INV-20261201-001-01</t></si><si><t>ABC Ltd</t></si></sst>',
    );
    fs.writeFileSync(
      path.join(directory, 'xl', 'worksheets', 'sheet1.xml'),
      '<worksheet><sheetData>' +
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
        '<row r="2"><c r="A2" t="inlineStr"><is><t>Amount</t></is></c><c r="B2"><v>1500</v></c></row>' +
        '<row r="3"><c r="A3" t="s"><v>2</v></c></row>' +
        '</sheetData></worksheet>',
    );
    const xlsx = path.join(directory, 'test.xlsx');
    execFileSync('/usr/bin/zip', ['-qr', xlsx, 'xl'], {
      cwd: directory,
    });

    const result = await extractDocumentText(xlsx);
    assert.ok(result);
    assert.equal(result.source, 'xlsx');
    assert.match(result.text, /Invoice No\tINV-20261201-001-01/);
    assert.match(result.text, /Amount\t1500/);
    assert.match(result.text, /ABC Ltd/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
