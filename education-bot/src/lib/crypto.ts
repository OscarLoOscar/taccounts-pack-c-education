import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';

const STRING_VERSION = 'v1';
const BUFFER_MAGIC = Buffer.from('LBAK1');

function keyBuffer(keyBase64: string): Buffer {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.length !== 32) {
    throw new Error('LOBSTER_SECRET_KEY must be a 32-byte base64 value.');
  }
  return key;
}

export function generateSecretKey(): string {
  return randomBytes(32).toString('base64');
}

export function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

export function encryptString(plaintext: string, keyBase64: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyBuffer(keyBase64), iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    STRING_VERSION,
    iv.toString('base64'),
    tag.toString('base64'),
    ciphertext.toString('base64'),
  ].join(':');
}

export function decryptString(payload: string, keyBase64: string): string {
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== STRING_VERSION) {
    throw new Error('Unsupported encrypted secret format.');
  }
  const iv = Buffer.from(parts[1] ?? '', 'base64');
  const tag = Buffer.from(parts[2] ?? '', 'base64');
  const ciphertext = Buffer.from(parts[3] ?? '', 'base64');
  const decipher = createDecipheriv('aes-256-gcm', keyBuffer(keyBase64), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString('utf8');
}

export function encryptBuffer(data: Buffer, keyBase64: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyBuffer(keyBase64), iv);
  const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([BUFFER_MAGIC, iv, tag, ciphertext]);
}

export function decryptBuffer(data: Buffer, keyBase64: string): Buffer {
  if (
    data.length < BUFFER_MAGIC.length + 12 + 16 ||
    !data.subarray(0, BUFFER_MAGIC.length).equals(BUFFER_MAGIC)
  ) {
    throw new Error('Unsupported encrypted backup format.');
  }
  const ivStart = BUFFER_MAGIC.length;
  const tagStart = ivStart + 12;
  const cipherStart = tagStart + 16;
  const iv = data.subarray(ivStart, tagStart);
  const tag = data.subarray(tagStart, cipherStart);
  const ciphertext = data.subarray(cipherStart);
  const decipher = createDecipheriv('aes-256-gcm', keyBuffer(keyBase64), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}
