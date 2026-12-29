import fs from 'node:fs';
import { chromium } from 'playwright-core';

const logPath = process.argv[2] ?? '/tmp/wa-login-live.log';
const outPath = process.argv[3] ?? '/tmp/wa-qr.png';

if (!fs.existsSync(logPath)) {
  console.error(`Log not found: ${logPath}`);
  process.exit(1);
}

const raw = fs.readFileSync(logPath, 'utf8');
const clean = raw
  .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
  .replace(/\x1b\][^\x07]*\x07/g, '')
  .replace(/\r\n/g, '\n')
  .replace(/\r/g, '\n');
const lines = clean.split('\n');

let start = -1;
for (let i = lines.length - 1; i >= 0; i -= 1) {
  if (lines[i].includes('scan this QR')) {
    start = i + 1;
    break;
  }
}
if (start < 0) {
  console.error('No QR marker found.');
  process.exit(1);
}

const qrLines = [];
let sawBlock = false;
for (let i = start; i < lines.length; i += 1) {
  const line = lines[i];
  const hasBlock = /[▄█▀]/.test(line);
  if (hasBlock) {
    sawBlock = true;
    qrLines.push(line);
    continue;
  }
  if (sawBlock) {
    if (line.trim() === '') {
      qrLines.push(line);
      continue;
    }
    break;
  }
}

if (qrLines.length < 10) {
  console.error('QR block not complete yet.');
  process.exit(2);
}

const width = Math.max(...qrLines.map((line) => line.length));
const matrix = [];
for (const line of qrLines) {
  const padded = line.padEnd(width, ' ');
  const top = [];
  const bottom = [];
  for (const ch of padded) {
    if (ch === '▀') {
      top.push(1);
      bottom.push(0);
    } else if (ch === '▄') {
      top.push(0);
      bottom.push(1);
    } else if (ch === '█') {
      top.push(1);
      bottom.push(1);
    } else {
      top.push(0);
      bottom.push(0);
    }
  }
  matrix.push(top, bottom);
}

const scale = 10;
const quiet = 4;
const outWidth = (width + quiet * 2) * scale;
const outHeight = (matrix.length + quiet * 2) * scale;

const rects = [];
for (let y = 0; y < matrix.length; y += 1) {
  for (let x = 0; x < width; x += 1) {
    if (matrix[y][x]) {
      rects.push(
        `<div style="position:absolute;left:${(x + quiet) * scale}px;top:${(y + quiet) * scale}px;width:${scale}px;height:${scale}px;background:#000"></div>`,
      );
    }
  }
}

const html = `<!doctype html><html><body style="margin:0;background:#fff;width:${outWidth}px;height:${outHeight}px;overflow:hidden"><div style="position:relative;width:${outWidth}px;height:${outHeight}px;background:#fff">${rects.join('')}</div></body></html>`;

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
});
try {
  const page = await browser.newPage({
    viewport: { width: outWidth, height: outHeight },
    deviceScaleFactor: 1,
  });
  await page.setContent(html, { waitUntil: 'load' });
  await page.screenshot({
    path: outPath,
    clip: { x: 0, y: 0, width: outWidth, height: outHeight },
  });
} finally {
  await browser.close();
}

console.log(`QR PNG: ${outPath}`);
console.log(`Size: ${outWidth}x${outHeight}px, modules: ${width}x${matrix.length}`);
