import path from 'node:path';
import type { Db } from '../db/connection.ts';
import type {
  DropboxClient,
  DropboxMetadata,
} from '../dropbox/client.ts';
import { createServiceDropboxClient } from '../dropbox/connection.ts';
import {
  joinDropboxPath,
  normalizeDropboxPath,
  resolveCompanyDropboxPath,
} from '../dropbox/paths.ts';
import type { CompanyRow } from '../repositories/platform-repo.ts';

export type DropboxTreeFile = {
  path: string;
  name: string;
  displayName: string;
  size: number | null;
};

export type DropboxTreeFolder = {
  path: string;
  name: string;
  folders: DropboxTreeFolder[];
  files: DropboxTreeFile[];
};

export type DropboxTree = {
  company: string;
  root: string;
  generatedAt: string;
  folderCount: number;
  fileCount: number;
  tree: DropboxTreeFolder;
};

type TreeInput = {
  platformDb: Db;
  companyDb: Db;
  company: CompanyRow;
  client?: DropboxClient;
  serviceBaseRoot?: string;
  subPath?: string;
  maxDepth?: number;
  maxEntries?: number;
};

function displayNameMap(
  db: Db,
  serviceBaseRoot: string,
): Map<string, string> {
  const rows = db
    .prepare(
      `SELECT dropbox_path, original_filename
       FROM upload_items
       WHERE dropbox_path IS NOT NULL
         AND original_filename IS NOT NULL`,
    )
    .all() as Array<{
    dropbox_path: string;
    original_filename: string;
  }>;
  const root = normalizeDropboxPath(serviceBaseRoot);
  const map = new Map<string, string>();
  for (const row of rows) {
    const normalized = normalizeDropboxPath(row.dropbox_path);
    map.set(normalized, row.original_filename);
    if (root !== '/' && normalized.startsWith(`${root}/`)) {
      map.set(normalized.slice(root.length), row.original_filename);
    }
  }
  return map;
}

export async function listCompanyDropboxTree(
  input: TreeInput,
): Promise<DropboxTree> {
  const service = input.client
    ? {
        client: input.client,
        serviceBaseRoot: input.serviceBaseRoot ?? '/',
      }
    : createServiceDropboxClient(input.platformDb);
  const companyRootPath = joinDropboxPath(
    service.serviceBaseRoot,
    'companies',
    input.company.code,
  );
  const rootPath = input.subPath
    ? resolveCompanyDropboxPath(companyRootPath, input.subPath)
    : companyRootPath;
  const names = displayNameMap(
    input.companyDb,
    service.serviceBaseRoot,
  );
  const serviceRoot = normalizeDropboxPath(
    service.serviceBaseRoot,
  );
  const maxDepth = input.maxDepth ?? 12;
  const maxEntries = input.maxEntries ?? 5000;

  let folderCount = 0;
  let fileCount = 0;
  let entryCount = 0;

  function displayNameFor(filePath: string, name: string): string {
    const normalized = normalizeDropboxPath(filePath);
    const relative =
      serviceRoot !== '/' &&
      normalized.startsWith(`${serviceRoot}/`)
        ? normalized.slice(serviceRoot.length)
        : normalized;
    return names.get(normalized) ?? names.get(relative) ?? name;
  }

  async function walk(
    folderPath: string,
    name: string,
    depth: number,
  ): Promise<DropboxTreeFolder> {
    const folder: DropboxTreeFolder = {
      path: folderPath,
      name,
      folders: [],
      files: [],
    };
    if (depth > maxDepth || entryCount >= maxEntries) {
      return folder;
    }
    let entries: DropboxMetadata[];
    try {
      entries = await service.client.listFolder(folderPath);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : String(error);
      if (/not[_\s-]?found|path\/not_found/i.test(message)) {
        return folder;
      }
      throw error;
    }
    const folders = entries
      .filter((entry) => entry['.tag'] === 'folder')
      .sort((a, b) => a.name.localeCompare(b.name));
    const files = entries
      .filter((entry) => entry['.tag'] === 'file')
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of files) {
      if (entryCount >= maxEntries) break;
      entryCount += 1;
      fileCount += 1;
      const filePath =
        entry.path_display ?? joinDropboxPath(folderPath, entry.name);
      folder.files.push({
        path: filePath,
        name: entry.name,
        displayName: displayNameFor(filePath, entry.name),
        size: entry.size ?? null,
      });
    }
    for (const entry of folders) {
      if (entryCount >= maxEntries) break;
      entryCount += 1;
      folderCount += 1;
      const childPath =
        entry.path_display ?? joinDropboxPath(folderPath, entry.name);
      folder.folders.push(
        await walk(childPath, entry.name, depth + 1),
      );
    }
    return folder;
  }

  const tree = await walk(
    rootPath,
    path.posix.basename(rootPath) || input.company.code,
    0,
  );
  return {
    company: input.company.code,
    root: rootPath,
    generatedAt: new Date().toISOString(),
    folderCount,
    fileCount,
    tree,
  };
}

export function flattenDropboxTree(
  tree: DropboxTree,
): DropboxTreeFile[] {
  const files: DropboxTreeFile[] = [];
  function walk(folder: DropboxTreeFolder): void {
    files.push(...folder.files);
    for (const child of folder.folders) walk(child);
  }
  walk(tree.tree);
  return files;
}

export type DropboxFileMatch = DropboxTreeFile & {
  exact: boolean;
};

function withoutExtension(name: string): string {
  return name.replace(/\.[^./]+$/, '');
}

export function findDropboxFiles(
  tree: DropboxTree,
  query: string,
): DropboxFileMatch[] {
  const needle = String(query ?? '').trim().toLowerCase();
  if (!needle) return [];
  const files = flattenDropboxTree(tree);
  const exact = files.filter((file) => {
    const display = file.displayName.toLowerCase();
    const actual = file.name.toLowerCase();
    return (
      display === needle ||
      actual === needle ||
      withoutExtension(file.displayName).toLowerCase() === needle ||
      withoutExtension(file.name).toLowerCase() === needle
    );
  });
  if (exact.length) {
    return exact.map((file) => ({ ...file, exact: true }));
  }
  return files
    .filter((file) => {
      const display = file.displayName.toLowerCase();
      const actual = file.name.toLowerCase();
      return (
        withoutExtension(display).includes(needle) ||
        withoutExtension(actual).includes(needle)
      );
    })
    .slice(0, 20)
    .map((file) => ({ ...file, exact: false }));
}

function hkLabel(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const hk = new Date(ms + 8 * 60 * 60 * 1000);
  return `${hk.toISOString().slice(0, 10)} ${hk
    .toISOString()
    .slice(11, 16)} HKT`;
}

export function dropboxTreeMarkdown(tree: DropboxTree): string {
  const lines: string[] = [];
  function render(folder: DropboxTreeFolder, depth: number): void {
    if (depth === 0) {
      lines.push(folder.name);
    } else {
      const indent = '   '.repeat(depth - 1);
      lines.push(`${indent} |_ 📁 ${folder.name}/`);
    }
    const fileIndent = '   '.repeat(depth);
    for (const file of folder.files) {
      lines.push(`${fileIndent} |_ 📄 ${file.displayName}`);
    }
    for (const child of folder.folders) {
      render(child, depth + 1);
    }
  }
  render(tree.tree, 0);
  return [
    `# Dropbox tree — ${tree.company}`,
    '',
    `Root: \`${tree.root}\``,
    `Generated: ${hkLabel(tree.generatedAt)}`,
    `Folders: ${tree.folderCount} · Files: ${tree.fileCount}`,
    '',
    '```text',
    ...lines,
    '```',
    '',
  ].join('\n');
}
