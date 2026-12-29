import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createControlServer } from '../src/bridge/control-server.ts';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(import.meta.dirname, '..');

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

function fakeTransport() {
  return {
    sent: [],
    media: [],
    async start() {},
    async stop() {},
    async sendText(target, text) {
      this.sent.push({ target, text });
    },
    async sendMedia(target, mediaPath, caption) {
      this.media.push({ target, mediaPath, caption });
    },
    status() {
      return {
        connected: true,
        healthState: 'healthy',
        lifecycle: 'connected',
        reconnectAttempts: 0,
        lastInboundAt: 123,
        lastOutboundAt: 456,
        detail: 'test',
      };
    },
    onMessage() {},
  };
}

async function rpc(port, token, body) {
  const response = await fetch(`http://127.0.0.1:${port}/rpc`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-bridge-token': token,
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}

test('control server sends text and reports status', async () => {
  const port = await freePort();
  const outbound = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-outbound-'));
  const transport = fakeTransport();
  const server = createControlServer(
    { port, token: 'secret', outboundMediaDir: outbound },
    transport,
    () => {},
  );
  await server.start();
  try {
    const sent = await rpc(port, 'secret', {
      op: 'sendText',
      target: '+15550009007',
      text: 'hello',
    });
    assert.equal(sent.status, 200);
    assert.deepEqual(transport.sent, [
      { target: '+15550009007', text: 'hello' },
    ]);

    const status = await rpc(port, 'secret', { op: 'status' });
    assert.equal(status.status, 200);
    assert.equal(status.data.channels.whatsapp.connected, true);
    assert.equal(status.data.channels.whatsapp.lastInboundAt, 123);

    const bad = await rpc(port, 'wrong', { op: 'status' });
    assert.equal(bad.status, 401);
  } finally {
    await server.stop();
  }
});

test('control server sends media only from the outbound directory', async () => {
  const port = await freePort();
  const outbound = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-outbound-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-outside-'));
  const good = path.join(outbound, 'receipt.pdf');
  const bad = path.join(outside, 'secret.pdf');
  fs.writeFileSync(good, 'pdf');
  fs.writeFileSync(bad, 'secret');
  const transport = fakeTransport();
  const server = createControlServer(
    { port, token: 'secret', outboundMediaDir: outbound },
    transport,
    () => {},
  );
  await server.start();
  try {
    const ok = await rpc(port, 'secret', {
      op: 'sendMedia',
      target: '+15550009007',
      mediaPath: good,
      caption: 'receipt',
    });
    assert.equal(ok.status, 200);
    assert.equal(transport.media.length, 1);
    assert.equal(transport.media[0].caption, 'receipt');

    const denied = await rpc(port, 'secret', {
      op: 'sendMedia',
      target: '+15550009007',
      mediaPath: bad,
      caption: 'nope',
    });
    assert.equal(denied.status, 500);
    assert.equal(transport.media.length, 1);
  } finally {
    await server.stop();
  }
});

test('bin/wa speaks the OpenClaw-compatible send form', async () => {
  const port = await freePort();
  const outbound = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-outbound-'));
  const transport = fakeTransport();
  const server = createControlServer(
    { port, token: 'secret', outboundMediaDir: outbound },
    transport,
    () => {},
  );
  await server.start();
  try {
    const { stdout } = await execFileAsync(
      path.join(ROOT, 'bin', 'wa'),
      [
        'message',
        'send',
        '--channel',
        'whatsapp',
        '--account',
        'test01',
        '--target',
        '+15550009007',
        '--message',
        'hello from shim',
        '--json',
      ],
      {
        env: {
          ...process.env,
          WA_BRIDGE_PORT: String(port),
          WA_BRIDGE_TOKEN: 'secret',
        },
      },
    );
    assert.match(stdout, /"ok":true/);
    assert.equal(transport.sent.length, 1);
    assert.equal(transport.sent[0].text, 'hello from shim');

    const status = await execFileAsync(
      path.join(ROOT, 'bin', 'wa'),
      ['channels', 'status', '--json'],
      {
        env: {
          ...process.env,
          WA_BRIDGE_PORT: String(port),
          WA_BRIDGE_TOKEN: 'secret',
        },
      },
    );
    const parsed = JSON.parse(status.stdout);
    assert.equal(parsed.channels.whatsapp.connected, true);
  } finally {
    await server.stop();
  }
});
