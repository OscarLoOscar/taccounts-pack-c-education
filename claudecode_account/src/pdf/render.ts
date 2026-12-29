import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser } from 'playwright-core';

let browser: Browser | null = null;

async function getBrowser(): Promise<Browser> {
  if (browser) {
    return browser;
  }
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch {
    browser = await chromium.launch({
      executablePath:
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      headless: true,
    });
  }
  return browser;
}

export async function renderHtmlToPdf(
  html: string,
  outputPath: string,
): Promise<void> {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const instance = await getBrowser();
  const page = await instance.newPage();
  try {
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await page.emulateMedia({ media: 'print' });
    await page.pdf({
      path: outputPath,
      format: 'A4',
      printBackground: true,
      preferCSSPageSize: true,
    });
  } finally {
    await page.close();
  }
}

export async function closePdfRenderer(): Promise<void> {
  if (browser) {
    await browser.close();
    browser = null;
  }
}
