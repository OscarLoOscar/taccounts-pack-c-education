import { chromium } from 'playwright-core';

const invoiceNumber = process.argv[2] ?? 'INV-20261124-02';
const amount = process.argv[3] ?? '500.00';
const outPath = process.argv[4] ?? '/tmp/phase6-receipt.png';

const html = `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<style>
  @page { margin: 0; }
  body {
    margin: 0;
    background: #f3f6f8;
    font-family: "PingFang TC", "Noto Sans TC", Arial, sans-serif;
    color: #102a43;
  }
  .phone { width: 900px; padding: 48px; }
  .card {
    background: #ffffff;
    border-radius: 28px;
    padding: 42px 46px;
    box-shadow: 0 18px 50px rgba(15, 47, 63, 0.12);
  }
  .bank { font-size: 22px; font-weight: 700; color: #0f2f3f; letter-spacing: 1px; }
  h1 { font-size: 38px; margin: 18px 0 6px; }
  .sub { font-size: 20px; color: #627d98; margin-bottom: 30px; }
  .amount { font-size: 64px; font-weight: 800; letter-spacing: 1px; margin: 26px 0 34px; }
  table { width: 100%; border-collapse: collapse; font-size: 22px; }
  td { padding: 14px 0; border-bottom: 1px solid #e4e9ee; }
  td.label { color: #627d98; width: 38%; }
  td.value { font-weight: 600; text-align: right; }
  .footer { margin-top: 34px; font-size: 18px; color: #829ab1; text-align: center; }
  .badge { display: inline-block; margin-top: 20px; padding: 8px 18px; border-radius: 999px; background: #e3f9e5; color: #207227; font-weight: 700; font-size: 20px; }
</style>
</head>
<body>
  <div class="phone">
    <div class="card">
      <div class="bank">HSBC 轉賬紀錄</div>
      <h1>銀行轉賬收據</h1>
      <div class="sub">Bank Transfer Receipt · FPS</div>
      <div class="amount">HK$ ${amount}</div>
      <table>
        <tr><td class="label">收款人 Payee</td><td class="value">openclaw_account</td></tr>
        <tr><td class="label">付款人 Payer</td><td class="value">Phase 6 Test Customer</td></tr>
        <tr><td class="label">日期 Date</td><td class="value">25/11/2026</td></tr>
        <tr><td class="label">發票 Invoice</td><td class="value">${invoiceNumber}</td></tr>
        <tr><td class="label">參考編號 Reference</td><td class="value">FPS-PHASE6-001</td></tr>
        <tr><td class="label">狀態 Status</td><td class="value">Completed</td></tr>
      </table>
      <div class="badge">Transfer successful</div>
      <div class="footer">此為系統測試用收據 · For testing only</div>
    </div>
  </div>
</body>
</html>`;

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 900, height: 900 },
    deviceScaleFactor: 2,
  });
  await page.setContent(html, { waitUntil: 'load' });
  await page.screenshot({ path: outPath, fullPage: true });
} finally {
  await browser.close();
}

console.log(outPath);
