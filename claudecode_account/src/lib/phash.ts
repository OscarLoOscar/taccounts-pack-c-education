import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function readBmpLuma(filePath: string): number[] {
  const data = fs.readFileSync(filePath);
  if (data.toString('ascii', 0, 2) !== 'BM') {
    throw new Error('Not a BMP file.');
  }
  const pixelOffset = data.readUInt32LE(10);
  const width = data.readInt32LE(18);
  const heightRaw = data.readInt32LE(22);
  const bpp = data.readUInt16LE(28);
  const compression = data.readUInt32LE(30);
  if (compression !== 0 || (bpp !== 24 && bpp !== 32)) {
    throw new Error('Unsupported BMP format.');
  }
  const height = Math.abs(heightRaw);
  const bottomUp = heightRaw > 0;
  const bytesPerPixel = bpp / 8;
  const rowStride = Math.ceil((width * bytesPerPixel) / 4) * 4;
  if (width !== 8 || height !== 8) {
    throw new Error('BMP must be 8x8.');
  }

  const result: number[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = bottomUp ? height - 1 - y : y;
    for (let x = 0; x < width; x += 1) {
      const offset =
        pixelOffset + row * rowStride + x * bytesPerPixel;
      const blue = data[offset] ?? 0;
      const green = data[offset + 1] ?? 0;
      const red = data[offset + 2] ?? 0;
      result.push(0.299 * red + 0.587 * green + 0.114 * blue);
    }
  }
  return result;
}

export async function perceptualHash(
  imagePath: string,
): Promise<string | null> {
  const temp = path.join(
    os.tmpdir(),
    `lobster-phash-${process.pid}-${Date.now()}.bmp`,
  );
  try {
    await execFileAsync(
      '/usr/bin/sips',
      [
        '--resampleHeightWidth',
        '8',
        '8',
        imagePath,
        '--out',
        temp,
        '-s',
        'format',
        'bmp',
      ],
      { timeout: 20_000, maxBuffer: 1024 * 1024 },
    );
    const values = readBmpLuma(temp);
    const average =
      values.reduce((sum, value) => sum + value, 0) /
      values.length;
    let hash = 0n;
    for (const value of values) {
      hash = (hash << 1n) | (value >= average ? 1n : 0n);
    }
    return hash.toString(16).padStart(16, '0');
  } catch {
    return null;
  } finally {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // Best-effort cleanup.
    }
  }
}

export function hammingDistanceHex(
  left: string | null,
  right: string | null,
): number | null {
  if (!left || !right) return null;
  try {
    let value = BigInt(`0x${left}`) ^ BigInt(`0x${right}`);
    let distance = 0;
    while (value) {
      distance += Number(value & 1n);
      value >>= 1n;
    }
    return distance;
  } catch {
    return null;
  }
}
