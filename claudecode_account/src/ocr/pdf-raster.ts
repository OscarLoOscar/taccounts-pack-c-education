import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { paths } from '../config.ts';

const execFileAsync = promisify(execFile);

export type RasterizedPdfPage = {
  pageNo: number;
  imagePath: string;
};

export type RasterizedPdf = {
  imagePath?: string;
  pages: RasterizedPdfPage[];
  pageCount: number | null;
  renderedPages: number;
  cleanup: () => void;
};

async function pdfPageCount(pdfPath: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync(
      '/usr/bin/mdls',
      ['-name', 'kMDItemNumberOfPages', '-raw', pdfPath],
      { timeout: 10_000 },
    );
    const count = Number(String(stdout).trim());
    return Number.isFinite(count) && count > 0 ? count : null;
  } catch {
    return null;
  }
}

async function ensureNativeRasterizer(): Promise<string | null> {
  const binary = path.join(paths.root, 'bin', 'pdf-raster');
  if (fs.existsSync(binary)) return binary;
  const source = path.join(
    paths.root,
    'scripts',
    'pdf-raster.swift',
  );
  if (!fs.existsSync(source) || !fs.existsSync('/usr/bin/swiftc')) {
    return null;
  }
  try {
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    await execFileAsync(
      '/usr/bin/swiftc',
      [
        '-O',
        '-framework',
        'PDFKit',
        '-framework',
        'AppKit',
        source,
        '-o',
        binary,
      ],
      { timeout: 180_000, maxBuffer: 4 * 1024 * 1024 },
    );
    return fs.existsSync(binary) ? binary : null;
  } catch {
    return null;
  }
}

async function rasterizeWithSips(
  pdfPath: string,
  directory: string,
): Promise<RasterizedPdf> {
  const imagePath = path.join(directory, 'page-001.png');
  try {
    await execFileAsync(
      '/usr/bin/sips',
      ['-s', 'format', 'png', pdfPath, '--out', imagePath],
      { timeout: 60_000 },
    );
    if (!fs.existsSync(imagePath)) {
      throw new Error('sips did not create a PNG from the PDF.');
    }
    const pageCount = await pdfPageCount(pdfPath);
    return {
      imagePath,
      pages: [{ pageNo: 1, imagePath }],
      pageCount,
      renderedPages: 1,
      cleanup: () => {
        fs.rmSync(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    fs.rmSync(directory, { recursive: true, force: true });
    throw new Error(
      `PDF rasterize failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

export async function rasterizePdfPages(
  pdfPath: string,
  options: { dpi?: number; maxPages?: number } = {},
): Promise<RasterizedPdf> {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'lobster-pdf-ocr-'),
  );
  const dpi = options.dpi ?? 220;
  const maxPages = options.maxPages ?? 20;
  const binary = await ensureNativeRasterizer();
  if (!binary) {
    return rasterizeWithSips(pdfPath, directory);
  }
  try {
    const { stdout } = await execFileAsync(
      binary,
      [
        '--input',
        pdfPath,
        '--out-dir',
        directory,
        '--dpi',
        String(dpi),
        '--max-pages',
        String(maxPages),
      ],
      { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout) as {
      pageCount?: number;
      files?: string[];
    };
    const pages = (parsed.files ?? []).map((file, index) => ({
      pageNo: index + 1,
      imagePath: file,
    }));
    if (!pages.length) {
      throw new Error('PDF rasterizer returned no pages.');
    }
    return {
      imagePath: pages[0]?.imagePath,
      pages,
      pageCount: parsed.pageCount ?? pages.length,
      renderedPages: pages.length,
      cleanup: () => {
        fs.rmSync(directory, { recursive: true, force: true });
      },
    };
  } catch {
    return rasterizeWithSips(pdfPath, directory);
  }
}

/**
 * Backwards-compatible first-page helper.
 */
export async function rasterizePdfFirstPage(
  pdfPath: string,
): Promise<RasterizedPdf> {
  return rasterizePdfPages(pdfPath, { maxPages: 1 });
}
