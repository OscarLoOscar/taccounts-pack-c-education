import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const TEXTUTIL = '/usr/bin/textutil';
const UNZIP = '/usr/bin/unzip';

const TEXTUTIL_EXTENSIONS = new Set([
  '.doc',
  '.docx',
  '.rtf',
  '.rtfd',
  '.odt',
  '.wordml',
  '.webarchive',
  '.html',
  '.htm',
]);

const PLAIN_TEXT_EXTENSIONS = new Set(['.txt', '.csv', '.md']);

const MAX_TEXT_CHARS = 200_000;
const MAX_XLSX_SHEETS = 5;
const EXEC_OPTIONS = {
  timeout: 30_000,
  maxBuffer: 32 * 1024 * 1024,
};

export type DocumentText = {
  text: string;
  source: 'textutil' | 'xlsx' | 'plain';
};

function decodeXml(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(Number(dec)),
    )
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractTextNodes(xml: string): string {
  const matches = [
    ...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g),
  ];
  return decodeXml(
    matches.map((match) => match[1] ?? '').join(''),
  );
}

function parseSharedStrings(xml: string): string[] {
  const items = xml.match(/<si(?:\s[^>]*)?>[\s\S]*?<\/si>/g) ?? [];
  return items.map((item) => extractTextNodes(item));
}

function parseWorksheet(
  xml: string,
  sharedStrings: string[],
): string[] {
  const rows = xml.match(/<row(?:\s[^>]*)?>[\s\S]*?<\/row>/g) ?? [];
  const lines: string[] = [];
  for (const rowXml of rows) {
    const cells =
      rowXml.match(/<c(?:\s[^>]*)?(?:\/>|>[\s\S]*?<\/c>)/g) ?? [];
    const values: string[] = [];
    for (const cell of cells) {
      const type = /\bt="([^"]*)"/.exec(cell)?.[1];
      let value = '';
      if (type === 'inlineStr') {
        value = extractTextNodes(cell);
      } else if (type === 's') {
        const index = Number(
          decodeXml(/<v>([\s\S]*?)<\/v>/.exec(cell)?.[1] ?? ''),
        );
        value = Number.isInteger(index)
          ? (sharedStrings[index] ?? '')
          : '';
      } else if (type === 'b') {
        const raw = /<v>([\s\S]*?)<\/v>/.exec(cell)?.[1];
        value = raw === '1' ? 'TRUE' : 'FALSE';
      } else {
        value = decodeXml(
          /<v>([\s\S]*?)<\/v>/.exec(cell)?.[1] ?? '',
        );
      }
      if (value !== '') values.push(value);
    }
    if (values.length) lines.push(values.join('\t'));
  }
  return lines;
}

async function extractXlsx(filePath: string): Promise<string> {
  if (!fs.existsSync(UNZIP)) return '';
  const { stdout } = await execFileAsync(
    UNZIP,
    ['-Z1', filePath],
    EXEC_OPTIONS,
  );
  const entries = stdout
    .split('\n')
    .map((entry) => entry.trim())
    .filter(Boolean);

  let sharedStrings: string[] = [];
  if (entries.includes('xl/sharedStrings.xml')) {
    const shared = await execFileAsync(
      UNZIP,
      ['-p', filePath, 'xl/sharedStrings.xml'],
      EXEC_OPTIONS,
    );
    sharedStrings = parseSharedStrings(shared.stdout);
  }

  const sheets = entries
    .filter((entry) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(entry))
    .sort()
    .slice(0, MAX_XLSX_SHEETS);
  const lines: string[] = [];
  for (const sheet of sheets) {
    const { stdout: sheetXml } = await execFileAsync(
      UNZIP,
      ['-p', filePath, sheet],
      EXEC_OPTIONS,
    );
    lines.push(...parseWorksheet(sheetXml, sharedStrings));
  }
  return lines.join('\n');
}

/**
 * Extract plain text from Word / Excel / text documents on macOS.
 *
 * - Word-family documents use the built-in `textutil` converter.
 * - `.xlsx` files are unzipped and their shared strings and sheet cells
 *   are read directly (no extra dependency).
 * - Legacy binary `.xls` is not supported; callers fall back to
 *   archive-only filing.
 */
export async function extractDocumentText(
  filePath: string,
): Promise<DocumentText | null> {
  const extension = path.extname(filePath).toLowerCase();
  try {
    if (PLAIN_TEXT_EXTENSIONS.has(extension)) {
      const text = fs.readFileSync(filePath, 'utf8');
      return { text: text.slice(0, MAX_TEXT_CHARS), source: 'plain' };
    }
    if (TEXTUTIL_EXTENSIONS.has(extension)) {
      if (!fs.existsSync(TEXTUTIL)) return null;
      const { stdout } = await execFileAsync(
        TEXTUTIL,
        ['-convert', 'txt', '-stdout', filePath],
        EXEC_OPTIONS,
      );
      return {
        text: stdout.slice(0, MAX_TEXT_CHARS),
        source: 'textutil',
      };
    }
    if (extension === '.xlsx') {
      const text = await extractXlsx(filePath);
      if (!text.trim()) return null;
      return { text: text.slice(0, MAX_TEXT_CHARS), source: 'xlsx' };
    }
  } catch {
    return null;
  }
  return null;
}
