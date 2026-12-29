import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type ExportFile = {
  absolutePath: string;
  relativePath: string;
  name: string;
  sizeBytes: number;
  mtimeMs: number;
};

export type ExportEntry = ExportFile & {
  isDirectory: boolean;
  fileCount: number;
};

export type ExportPage = {
  folder: string;
  filter: string;
  page: number;
  pages: number;
  pageSize: number;
  total: number;
  entries: ExportEntry[];
};

const PAGE_SIZE = 10;
const MAX_PAGE_SIZE = 50;

function inside(root: string, candidate: string): boolean {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(candidate);
  return (
    resolved === resolvedRoot ||
    resolved.startsWith(`${resolvedRoot}${path.sep}`)
  );
}

function safeFolder(folder: string): string {
  const value = String(folder ?? '').trim().replace(/^\/+|\/+$/g, '');
  if (!value) return '';
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error('Folder name may only contain A-Z, a-z, 0-9, _ and -.');
  }
  return value;
}

function countFiles(directory: string, depth = 0): number {
  if (depth > 3) return 0;
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      total += countFiles(path.join(directory, entry.name), depth + 1);
    } else if (entry.isFile()) {
      total += 1;
    }
  }
  return total;
}

export function listExportEntries(input: {
  exportsRoot: string;
  folder?: string;
  filter?: string;
  page?: number;
  pageSize?: number;
}): ExportPage {
  const root = path.resolve(input.exportsRoot);
  const folder = safeFolder(input.folder ?? '');
  const target = folder ? path.join(root, folder) : root;
  if (!inside(root, target)) {
    throw new Error('Folder must stay inside the company exports directory.');
  }
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
    return {
      folder,
      filter: String(input.filter ?? '').trim(),
      page: 1,
      pages: 0,
      pageSize: PAGE_SIZE,
      total: 0,
      entries: [],
    };
  }
  const filter = String(input.filter ?? '').trim();
  const normalized = filter.replace(/[-\s]/g, '').toLowerCase();
  const matches = (name: string): boolean => {
    if (!filter) return true;
    const lower = name.toLowerCase();
    if (lower.includes(filter.toLowerCase())) return true;
    if (normalized && lower.replace(/[-\s]/g, '').includes(normalized)) {
      return true;
    }
    return false;
  };

  const all: ExportEntry[] = [];
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    if (!matches(entry.name)) continue;
    const absolutePath = path.join(target, entry.name);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(absolutePath);
    } catch {
      continue;
    }
    all.push({
      absolutePath,
      relativePath: path.relative(root, absolutePath),
      name: entry.name,
      sizeBytes: entry.isFile() ? stat.size : 0,
      mtimeMs: stat.mtimeMs,
      isDirectory: entry.isDirectory(),
      fileCount: entry.isDirectory() ? countFiles(absolutePath) : 1,
    });
  }

  all.sort((a, b) => {
    if (!folder && a.isDirectory !== b.isDirectory) {
      return a.isDirectory ? -1 : 1;
    }
    if (!folder) return a.name.localeCompare(b.name);
    return b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name);
  });

  const pageSize = Math.min(
    MAX_PAGE_SIZE,
    Math.max(1, Number(input.pageSize ?? PAGE_SIZE) || PAGE_SIZE),
  );
  const pages = Math.max(1, Math.ceil(all.length / pageSize));
  const page = Math.min(
    pages,
    Math.max(1, Number(input.page ?? 1) || 1),
  );
  const start = (page - 1) * pageSize;
  return {
    folder,
    filter,
    page,
    pages,
    pageSize,
    total: all.length,
    entries: all.slice(start, start + pageSize),
  };
}

function walkFiles(
  root: string,
  directory: string,
  output: ExportFile[],
  depth = 0,
): void {
  if (depth > 8) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      walkFiles(root, absolutePath, output, depth + 1);
      continue;
    }
    if (!entry.isFile()) continue;
    try {
      const stat = fs.statSync(absolutePath);
      output.push({
        absolutePath,
        relativePath: path.relative(root, absolutePath),
        name: entry.name,
        sizeBytes: stat.size,
        mtimeMs: stat.mtimeMs,
      });
    } catch {
      // Ignore files that disappear during the walk.
    }
  }
}

export function listExportFiles(exportsRoot: string): ExportFile[] {
  const root = path.resolve(exportsRoot);
  const files: ExportFile[] = [];
  walkFiles(root, root, files);
  return files;
}

export function latestExportFile(input: {
  exportsRoot: string;
  folder: string;
}): ExportFile | null {
  const root = path.resolve(input.exportsRoot);
  const folder = safeFolder(input.folder);
  const target = path.join(root, folder);
  if (!inside(root, target) || !fs.existsSync(target)) return null;
  const files: ExportFile[] = [];
  walkFiles(root, target, files);
  const pdfs = files.filter((file) =>
    file.name.toLowerCase().endsWith('.pdf'),
  );
  const candidates = pdfs.length ? pdfs : files;
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates[0] ?? null;
}

export function resolveDirectoryFile(
  directory: string,
): ExportFile | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return null;
  }
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(directory, entry.name))
    .filter((filePath) => fs.existsSync(filePath))
    .map((filePath) => {
      const stat = fs.statSync(filePath);
      return {
        absolutePath: filePath,
        relativePath: path.basename(filePath),
        name: path.basename(filePath),
        sizeBytes: stat.size,
        mtimeMs: stat.mtimeMs,
      };
    });
  const pdfs = files.filter((file) =>
    file.name.toLowerCase().endsWith('.pdf'),
  );
  const candidates = pdfs.length ? pdfs : files;
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates[0] ?? null;
}

export function resolveExportReference(input: {
  exportsRoot: string;
  reference: string;
}): ExportFile[] {
  const root = path.resolve(input.exportsRoot);
  const reference = String(input.reference ?? '')
    .trim()
    .replace(/^#/, '')
    .replace(/^["'`]+|["'`]+$/g, '');
  if (!reference) return [];

  const last = reference.toLowerCase();
  if (
    last === 'last invoice' ||
    last === 'last receipt' ||
    last === 'last quote' ||
    last === 'last quotation'
  ) {
    const folder =
      last === 'last invoice'
        ? 'invoices'
        : last === 'last receipt'
          ? 'receipts'
          : 'quotations';
    const file = latestExportFile({ exportsRoot: root, folder });
    return file ? [file] : [];
  }

  if (path.isAbsolute(reference)) {
    if (!inside(root, reference)) return [];
    if (fs.existsSync(reference) && fs.statSync(reference).isFile()) {
      const stat = fs.statSync(reference);
      return [
        {
          absolutePath: reference,
          relativePath: path.relative(root, reference),
          name: path.basename(reference),
          sizeBytes: stat.size,
          mtimeMs: stat.mtimeMs,
        },
      ];
    }
    return [];
  }

  if (reference.includes('/')) {
    const candidate = path.resolve(root, reference);
    if (inside(root, candidate) && fs.existsSync(candidate)) {
      if (fs.statSync(candidate).isFile()) {
        const stat = fs.statSync(candidate);
        return [
          {
            absolutePath: candidate,
            relativePath: path.relative(root, candidate),
            name: path.basename(candidate),
            sizeBytes: stat.size,
            mtimeMs: stat.mtimeMs,
          },
        ];
      }
      const file = resolveDirectoryFile(candidate);
      return file ? [file] : [];
    }
  }

  const lower = reference.toLowerCase();
  const normalized = lower.replace(/[-\s]/g, '');
  let files = listExportFiles(root).filter((file) => {
    const rel = file.relativePath.toLowerCase();
    const name = file.name.toLowerCase();
    if (rel.includes(lower) || name.includes(lower)) return true;
    if (
      normalized &&
      rel.replace(/[-\s]/g, '').includes(normalized)
    ) {
      return true;
    }
    return false;
  });
  if (!/\.(pdf|html|json|csv|xlsx?|docx?|zip)$/i.test(reference)) {
    const pdfs = files.filter((file) =>
      file.name.toLowerCase().endsWith('.pdf'),
    );
    if (pdfs.length) files = pdfs;
  }
  files.sort((a, b) => {
    const aExact =
      a.name.toLowerCase() === lower ? 0 : 1;
    const bExact =
      b.name.toLowerCase() === lower ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    return b.mtimeMs - a.mtimeMs;
  });
  return files.slice(0, 30);
}

export function findExportFiles(input: {
  exportsRoot: string;
  query: string;
  limit?: number;
}): ExportFile[] {
  return resolveExportReference({
    exportsRoot: input.exportsRoot,
    reference: input.query,
  }).slice(0, Math.min(50, Math.max(1, input.limit ?? 10)));
}

export type ExportZip = {
  zipPath: string;
  fileCount: number;
  totalBytes: number;
  cleanup: () => void;
};

export async function createExportZip(input: {
  exportsRoot: string;
  folder: string;
  filter?: string;
  maxFiles?: number;
  maxBytes?: number;
}): Promise<ExportZip> {
  const root = path.resolve(input.exportsRoot);
  const folder = safeFolder(input.folder);
  if (!folder) {
    throw new Error('Folder is required for a ZIP.');
  }
  const filter = String(input.filter ?? '').trim();
  const normalized = filter.replace(/[-\s]/g, '').toLowerCase();
  const maxFiles = Math.min(500, Math.max(1, input.maxFiles ?? 100));
  const maxBytes = Math.max(
    1,
    input.maxBytes ?? 40 * 1024 * 1024,
  );
  let files = listExportFiles(root).filter((file) =>
    file.relativePath.startsWith(`${folder}/`),
  );
  if (filter) {
    files = files.filter((file) => {
      const rel = file.relativePath.toLowerCase();
      return (
        rel.includes(filter.toLowerCase()) ||
        (normalized &&
          rel.replace(/[-\s]/g, '').includes(normalized))
      );
    });
  }
  if (!files.length) {
    throw new Error(
      `No files found for ${folder}${filter ? ` / ${filter}` : ''}.`,
    );
  }
  const pdfs = files.filter((file) =>
    file.name.toLowerCase().endsWith('.pdf'),
  );
  if (pdfs.length) files = pdfs;
  if (files.length > maxFiles) {
    throw new Error(
      `Too many files (${files.length}); narrow the filter to ${maxFiles} or fewer.`,
    );
  }
  const totalBytes = files.reduce(
    (sum, file) => sum + file.sizeBytes,
    0,
  );
  if (totalBytes > maxBytes) {
    throw new Error(
      `Files total ${totalBytes} bytes; narrow the filter to under ${maxBytes} bytes.`,
    );
  }
  const tmpDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'lobster-zip-'),
  );
  const zipPath = path.join(tmpDir, `${folder}.zip`);
  await execFileAsync(
    '/usr/bin/zip',
    ['-q', zipPath, ...files.map((file) => file.relativePath)],
    {
      cwd: root,
      timeout: 120_000,
      maxBuffer: 8 * 1024 * 1024,
    },
  );
  return {
    zipPath,
    fileCount: files.length,
    totalBytes,
    cleanup: () => {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Best effort.
      }
    },
  };
}
