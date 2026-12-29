import { createHmac, timingSafeEqual } from 'node:crypto';
import { sha256Hex } from '../lib/crypto.ts';
import type { IntegrationConfig } from './flowauto-config.ts';

export class FlowautoApiError extends Error {
  status: number;
  code: string;
  details: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type FlowautoRequestParts = {
  method: string;
  path: string;
  timestamp: string;
  bodyHash: string;
};

export function flowautoSigningPayload(parts: FlowautoRequestParts): string {
  return [
    parts.timestamp,
    parts.method.toUpperCase(),
    parts.path,
    parts.bodyHash,
  ].join('\n');
}

export function signFlowautoRequest(
  secret: string,
  parts: FlowautoRequestParts,
): string {
  return createHmac('sha256', secret)
    .update(flowautoSigningPayload(parts))
    .digest('hex');
}

export function verifyFlowautoWebhookSignature(input: {
  secret: string;
  timestamp: string;
  body: string;
  signature: string;
  nowSeconds?: number;
  maxSkewSeconds?: number;
}): boolean {
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ts = Number(input.timestamp);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > (input.maxSkewSeconds ?? 300)) {
    return false;
  }
  const expected = createHmac('sha256', input.secret)
    .update(`${input.timestamp}.${input.body}`)
    .digest('hex');
  if (!/^[0-9a-f]+$/i.test(input.signature)) return false;
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(input.signature, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

export type MultipartPart = {
  name: string;
  value?: string;
  fileName?: string;
  contentType?: string;
  data?: Buffer;
};

export function buildMultipartBody(
  parts: MultipartPart[],
  boundary = `----flowauto${Date.now().toString(16)}`,
): { body: Buffer; contentType: string } {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`));
    if (part.fileName !== undefined) {
      chunks.push(
        Buffer.from(
          `Content-Disposition: form-data; name="${part.name}"; filename="${part.fileName.replace(/"/g, '')}"\r\n`,
        ),
      );
      chunks.push(
        Buffer.from(
          `Content-Type: ${part.contentType ?? 'application/octet-stream'}\r\n\r\n`,
        ),
      );
      chunks.push(part.data ?? Buffer.alloc(0));
      chunks.push(Buffer.from('\r\n'));
    } else {
      chunks.push(
        Buffer.from(
          `Content-Disposition: form-data; name="${part.name}"\r\n\r\n${part.value ?? ''}\r\n`,
        ),
      );
    }
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

export async function flowautoRequest<T = unknown>(
  config: Pick<IntegrationConfig, 'base_url' | 'key_id' | 'secret'>,
  input: {
    method: 'GET' | 'POST' | 'PUT' | 'DELETE';
    path: string;
    json?: unknown;
    rawBody?: Buffer | string;
    contentType?: string;
    externalActor?: string;
    fetchImpl?: typeof fetch;
  },
): Promise<T> {
  if (!input.path.startsWith('/')) {
    throw new Error('Integration API path must start with /');
  }
  const pathname = `/api/integration/v1${input.path}`;
  const url = `${config.base_url.replace(/\/+$/, '')}${pathname}`;
  let rawBody: Buffer;
  let contentType: string;
  if (input.rawBody !== undefined) {
    rawBody = Buffer.isBuffer(input.rawBody)
      ? input.rawBody
      : Buffer.from(input.rawBody, 'utf8');
    contentType = input.contentType ?? 'application/octet-stream';
  } else if (input.json !== undefined) {
    rawBody = Buffer.from(JSON.stringify(input.json), 'utf8');
    contentType = 'application/json';
  } else {
    rawBody = Buffer.alloc(0);
    contentType = '';
  }
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = signFlowautoRequest(config.secret, {
    method: input.method,
    path: pathname,
    timestamp,
    bodyHash: sha256Hex(rawBody),
  });
  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.key_id}.${config.secret}`,
    'x-timestamp': timestamp,
    'x-signature': signature,
  };
  if (contentType) headers['content-type'] = contentType;
  if (input.externalActor) headers['x-external-actor'] = input.externalActor;
  const fetcher = input.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetcher(url, {
      method: input.method,
      headers,
      body:
        input.method === 'GET' || input.method === 'DELETE'
          ? input.rawBody !== undefined
            ? new Uint8Array(rawBody)
            : undefined
          : new Uint8Array(rawBody),
    });
  } catch (error) {
    throw new FlowautoApiError(
      0,
      'NETWORK',
      error instanceof Error ? error.message : 'Network error',
    );
  }
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!response.ok) {
    const err = (parsed as { error?: { code?: string; message?: string } } | null)
      ?.error;
    throw new FlowautoApiError(
      response.status,
      err?.code ?? `HTTP_${response.status}`,
      err?.message ?? text.slice(0, 200) ?? 'Request failed',
      parsed,
    );
  }
  return parsed as T;
}

export type FlowautoAccount = {
  code: string;
  name: string;
  type: string;
  normal: string;
};

export type FlowautoJournalEntryResult = {
  status: 'POSTED' | 'PENDING_APPROVAL';
  duplicate: boolean;
  entryId?: string;
  entryNo?: number;
  hash?: string;
  prevHash?: string;
  pendingId?: string;
  sourceEntryId: string;
};

export function createFlowautoClient(
  config: Pick<IntegrationConfig, 'base_url' | 'key_id' | 'secret'>,
  options: { fetchImpl?: typeof fetch } = {},
) {
  const req = <T>(input: Parameters<typeof flowautoRequest>[1]) =>
    flowautoRequest<T>(config, { ...input, fetchImpl: options.fetchImpl });
  return {
    getCompany: () =>
      req<{ company: Record<string, unknown> }>({ method: 'GET', path: '/company' }),
    putCompanyMapping: (body: Record<string, unknown>) =>
      req({ method: 'PUT', path: '/company', json: body }),
    getCompanyStatus: () =>
      req<{
        company: Record<string, unknown>;
        members: Array<Record<string, unknown>>;
      }>({ method: 'GET', path: '/company/status' }),
    listAccounts: () =>
      req<{ accounts: FlowautoAccount[] }>({ method: 'GET', path: '/accounts' }),
    listAccountMappings: (sourceSystem = 'claudecode') =>
      req<{ mappings: Array<{ sourceCode: string; targetCode: string }> }>({
        method: 'GET',
        path: `/account-mappings?sourceSystem=${encodeURIComponent(sourceSystem)}`,
      }),
    putAccountMappings: (
      sourceSystem: string,
      mappings: Array<{ sourceCode: string; targetCode: string }>,
    ) =>
      req({
        method: 'PUT',
        path: '/account-mappings',
        json: { sourceSystem, mappings },
      }),
    upsertParty: (party: {
      externalId: string;
      name: string;
      type?: string;
      partyNo?: string;
    }) => req({ method: 'POST', path: '/parties', json: party }),
    importJournal: (entry: Record<string, unknown>) =>
      req<{
        entry: FlowautoJournalEntryResult;
        duplicate: boolean;
      }>({ method: 'POST', path: '/journal/entries', json: entry }),
    listJournalEntries: (sourceNumber?: string) =>
      req<{
        entries: Array<{
          id: string;
          entryNo: number;
          hash: string;
          sourceEntryId: string | null;
          status: string;
          lines: Array<{ debit: string; credit: string }>;
        }>;
      }>({
        method: 'GET',
        path: `/journal/entries${sourceNumber ? `?sourceNumber=${encodeURIComponent(sourceNumber)}` : ''}`,
      }),
    voidJournal: (sourceEntryId: string) =>
      req<{
        ok: boolean;
        alreadyVoid: boolean;
        entryId: string;
        entryNo: number;
      }>({
        method: 'POST',
        path: '/journal/entries/void',
        json: { sourceEntryId },
      }),
    uploadDocument: (parts: MultipartPart[]) => {
      const { body, contentType } = buildMultipartBody(parts);
      return req<{ document: Record<string, unknown>; duplicate: boolean }>({
        method: 'POST',
        path: '/documents',
        rawBody: body,
        contentType,
      });
    },
    listDocuments: (query = '') =>
      req<{ documents: Array<Record<string, unknown>> }>({
        method: 'GET',
        path: `/documents${query ? `?${query}` : ''}`,
      }),
    flushEvents: () =>
      req<{ ok: boolean; attempted: number; delivered: number; failed: number; skipped: number }>({
        method: 'POST',
        path: '/events/flush',
      }),
    listPeriods: () =>
      req<{ periodLocks: Array<{ period: string; note?: string }> }>({
        method: 'GET',
        path: '/periods',
      }),
    lockPeriod: (period: string, note?: string) =>
      req({ method: 'POST', path: '/periods', json: { period, note } }),
    unlockPeriod: (period: string) =>
      req({ method: 'DELETE', path: '/periods', json: { period } }),
    listApprovals: (status = 'PENDING') =>
      req<{ approvals: Array<Record<string, unknown>> }>({
        method: 'GET',
        path: `/approvals?status=${encodeURIComponent(status)}`,
      }),
  };
}
