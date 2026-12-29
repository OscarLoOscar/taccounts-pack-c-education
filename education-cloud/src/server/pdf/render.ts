/**
 * HTML → PDF 渲染器（伺服器專用）
 * 沿用 claudecode_account 已驗證嘅做法：playwright-core + 本機 Chrome
 * （channel: "chrome"），A4、printBackground、中文字體由 CSS font stack 處理。
 */
import { chromium, type Browser } from "playwright-core";

const globalForPdf = globalThis as unknown as {
  __taccountPdfBrowser?: Browser | null;
};

async function getBrowser(): Promise<Browser> {
  const existing = globalForPdf.__taccountPdfBrowser;
  if (existing && existing.isConnected()) return existing;

  let browser: Browser;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: true });
  } catch {
    browser = await chromium.launch({
      executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      headless: true,
    });
  }
  globalForPdf.__taccountPdfBrowser = browser;
  return browser;
}

/** 將完整 HTML 字串渲染成 PDF bytes（A4） */
export async function renderHtmlToPdf(html: string): Promise<Buffer> {
  const instance = await getBrowser();
  const page = await instance.newPage();
  try {
    await page.setContent(html, { waitUntil: "load" });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await page.emulateMedia({ media: "print" });
    const pdf = await page.pdf({
      format: "A4",
      printBackground: true,
      preferCSSPageSize: true,
    });
    return Buffer.from(pdf);
  } finally {
    await page.close();
  }
}

/** 關閉快取的 browser（測試／指令收尾用） */
export async function closePdfRenderer(): Promise<void> {
  const browser = globalForPdf.__taccountPdfBrowser;
  globalForPdf.__taccountPdfBrowser = null;
  if (browser) {
    await browser.close().catch(() => {});
  }
}
