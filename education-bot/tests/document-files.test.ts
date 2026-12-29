import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  createExportZip,
  findExportFiles,
  latestExportFile,
  listExportEntries,
  resolveDirectoryFile,
  resolveExportReference,
} from '../src/services/document-files.ts';

function setup() {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'lobster-document-files-'),
  );
  const exportsRoot = path.join(root, 'exports');
  const add = (relative: string, mtime: number) => {
    const file = path.join(exportsRoot, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, relative);
    fs.utimesSync(file, mtime, mtime);
    return file;
  };
  add('invoices/INV-20261128-002-01/TEST01_INV-20261128-002-01.pdf', 1_700_000_000);
  add('invoices/INV-20261128-002-01/TEST01_INV-20261128-002-01.html', 1_700_000_001);
  add('invoices/INV-20261127-001-04/TEST01_INV-20261127-001-04.pdf', 1_700_000_100);
  add('invoices/INV-20261126-001-01/TEST01_INV-20261126-001-01.pdf', 1_700_000_200);
  add('receipts/RCT-20261128-002-01/TEST01_RCT-20261128-002-01.pdf', 1_700_000_300);
  add('quotations/202611280020101/TEST01-202611280020101.pdf', 1_700_000_400);
  return {
    root,
    exportsRoot,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

test('paginates and filters export folders', () => {
  const context = setup();
  try {
    const rootPage = listExportEntries({
      exportsRoot: context.exportsRoot,
    });
    assert.equal(rootPage.total, 3);
    assert.deepEqual(
      rootPage.entries.map((entry) => entry.name),
      ['invoices', 'quotations', 'receipts'],
    );

    const first = listExportEntries({
      exportsRoot: context.exportsRoot,
      folder: 'invoices',
      filter: '202611',
      page: 1,
      pageSize: 2,
    });
    assert.equal(first.total, 3);
    assert.equal(first.pages, 2);
    assert.equal(first.entries.length, 2);
    assert.match(first.entries[0]!.name, /INV-2026112/);

    const second = listExportEntries({
      exportsRoot: context.exportsRoot,
      folder: 'invoices',
      filter: '2026-11',
      page: 2,
      pageSize: 2,
    });
    assert.equal(second.page, 2);
    assert.equal(second.entries.length, 1);
  } finally {
    context.cleanup();
  }
});

test('resolves a document number, last document, and directory', () => {
  const context = setup();
  try {
    const invoice = resolveExportReference({
      exportsRoot: context.exportsRoot,
      reference: 'INV-20261128-002-01',
    });
    assert.equal(invoice.length, 1);
    assert.match(invoice[0]!.absolutePath, /\.pdf$/);

    const last = latestExportFile({
      exportsRoot: context.exportsRoot,
      folder: 'invoices',
    });
    assert.match(last!.name, /INV-20261126-001-01\.pdf$/);

    const directory = resolveDirectoryFile(
      path.dirname(invoice[0]!.absolutePath),
    );
    assert.match(directory!.absolutePath, /\.pdf$/);

    const traversal = resolveExportReference({
      exportsRoot: context.exportsRoot,
      reference: '../../.env',
    });
    assert.deepEqual(traversal, []);
  } finally {
    context.cleanup();
  }
});

test('finds files by name or document number', () => {
  const context = setup();
  try {
    const byNumber = findExportFiles({
      exportsRoot: context.exportsRoot,
      query: 'RCT-20261128-002-01',
      limit: 5,
    });
    assert.equal(byNumber.length, 1);
    assert.match(byNumber[0]!.name, /RCT-20261128-002-01\.pdf$/);

    const byName = findExportFiles({
      exportsRoot: context.exportsRoot,
      query: '20261127',
      limit: 5,
    });
    assert.equal(byName.length, 1);
    assert.match(byName[0]!.name, /INV-20261127-001-04\.pdf$/);
  } finally {
    context.cleanup();
  }
});

test('creates a ZIP for a filtered folder', async () => {
  const context = setup();
  try {
    const zip = await createExportZip({
      exportsRoot: context.exportsRoot,
      folder: 'invoices',
      filter: 'INV-20261128-002-01',
    });
    try {
      assert.equal(zip.fileCount, 1);
      assert.ok(fs.existsSync(zip.zipPath));
      const listing = execFileSync('/usr/bin/unzip', [
        '-Z1',
        zip.zipPath,
      ]).toString();
      assert.match(listing, /INV-20261128-002-01\.pdf/);
      assert.doesNotMatch(listing, /\.html/);
    } finally {
      zip.cleanup();
    }

    await assert.rejects(
      createExportZip({
        exportsRoot: context.exportsRoot,
        folder: 'invoices',
        filter: '202611',
        maxFiles: 1,
      }),
      /Too many files/,
    );
  } finally {
    context.cleanup();
  }
});
