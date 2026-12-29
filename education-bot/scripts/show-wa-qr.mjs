import fs from 'node:fs';

const logPath = process.argv[2] ?? '/tmp/wa-login-live.log';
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
  console.error('No QR marker found in log.');
  process.exit(1);
}

const qr = [];
let sawBlock = false;
for (let i = start; i < lines.length; i += 1) {
  const line = lines[i];
  const hasBlock = /[▄█▀]/.test(line);
  if (hasBlock) {
    sawBlock = true;
    qr.push(line);
    continue;
  }
  if (sawBlock) {
    // First non-block line after a QR ends the block.
    if (line.trim() === '') {
      qr.push(line);
      continue;
    }
    break;
  }
}

if (!qr.length) {
  console.error('QR block not found yet.');
  process.exit(2);
}

console.log(qr.join('\n').replace(/\s+$/g, ''));
