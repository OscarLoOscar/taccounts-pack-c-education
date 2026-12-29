import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { Logger, Transport } from './transport.ts';

type ControlConfig = {
  port: number;
  token: string;
  outboundMediaDir: string;
};

type ControlServer = {
  start(): Promise<void>;
  stop(): Promise<void>;
};

const MAX_BODY_BYTES = 2 * 1024 * 1024;

function readBody(request: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function json(response: http.ServerResponse, status: number, body: unknown): void {
  const payload = `${JSON.stringify(body)}\n`;
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  response.end(payload);
}

function safeMediaPath(root: string, candidate: string): string {
  const resolved = path.resolve(candidate);
  const base = path.resolve(root);
  if (resolved !== base && !resolved.startsWith(`${base}${path.sep}`)) {
    throw new Error('mediaPath must be inside the bridge outbound media directory');
  }
  if (!fs.existsSync(resolved)) {
    throw new Error(`mediaPath not found: ${resolved}`);
  }
  return resolved;
}

export function createControlServer(
  config: ControlConfig,
  transport: Transport,
  logger: Logger,
): ControlServer {
  let server: http.Server | null = null;

  async function handle(
    request: http.IncomingMessage,
    response: http.ServerResponse,
  ): Promise<void> {
    if (request.method !== 'POST' || request.url !== '/rpc') {
      json(response, 404, { ok: false, error: 'not found' });
      return;
    }
    const token = String(request.headers['x-bridge-token'] ?? '');
    if (token !== config.token) {
      json(response, 401, { ok: false, error: 'unauthorized' });
      return;
    }
    let payload: any;
    try {
      payload = JSON.parse(await readBody(request));
    } catch (error) {
      json(response, 400, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    const op = String(payload?.op ?? '');
    try {
      if (op === 'sendText') {
        const target = String(payload.target ?? '').trim();
        const text = String(payload.text ?? '');
        if (!target) throw new Error('target is required');
        await transport.sendText(target, text);
        json(response, 200, { ok: true });
        return;
      }
      if (op === 'sendMedia') {
        const target = String(payload.target ?? '').trim();
        const mediaPath = safeMediaPath(
          config.outboundMediaDir,
          String(payload.mediaPath ?? ''),
        );
        if (!target) throw new Error('target is required');
        await transport.sendMedia(
          target,
          mediaPath,
          String(payload.caption ?? ''),
        );
        json(response, 200, { ok: true });
        return;
      }
      if (op === 'status') {
        const status = transport.status();
        json(response, 200, {
          ok: true,
          channels: {
            whatsapp: {
              connected: status.connected,
              healthState: status.healthState,
              lifecycle: status.lifecycle,
              reconnectAttempts: status.reconnectAttempts,
              lastInboundAt: status.lastInboundAt,
              lastOutboundAt: status.lastOutboundAt,
            },
          },
          eventLoop: { degraded: false },
        });
        return;
      }
      json(response, 400, { ok: false, error: `unknown op: ${op}` });
    } catch (error) {
      logger(
        `control ${op} failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      json(response, 500, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    start() {
      return new Promise((resolve, reject) => {
        server = http.createServer((request, response) => {
          void handle(request, response).catch((error) => {
            logger(
              `control server error: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
            try {
              json(response, 500, { ok: false, error: 'internal error' });
            } catch {
              // Response may already be closed.
            }
          });
        });
        server.on('error', reject);
        server.listen(config.port, '127.0.0.1', () => {
          logger(`control server listening on 127.0.0.1:${config.port}`);
          resolve();
        });
      });
    },
    async stop() {
      if (!server) return;
      await new Promise<void>((resolve) => {
        server?.close(() => resolve());
      });
      server = null;
    },
  };
}
