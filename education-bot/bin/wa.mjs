#!/usr/bin/env node
// OpenClaw-compatible WhatsApp CLI shim used by the router.
//
// Supported forms:
//   wa message send --channel whatsapp --account test01 --target <jid|phone> \
//      --message <text> [--media <file>] [--json]
//   wa channels status --json
//
// The shim talks to the locally running bridge over loopback HTTP only.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function parseFlags(args) {
  const flags = {};
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = args[index + 1];
    if (next && !next.startsWith('--')) {
      flags[key] = next;
      index += 1;
    } else {
      flags[key] = true;
    }
  }
  return flags;
}

function token() {
  if (process.env.WA_BRIDGE_TOKEN) return process.env.WA_BRIDGE_TOKEN;
  const home =
    process.env.LOBSTER_BRIDGE_HOME ??
    path.join(os.homedir(), '.claudecode-accounting');
  try {
    return fs.readFileSync(path.join(home, 'bridge-token'), 'utf8').trim();
  } catch {
    fail('bridge token not found; is the bridge running?');
  }
}

async function rpc(op, payload) {
  const port = process.env.WA_BRIDGE_PORT ?? '18790';
  const response = await fetch(`http://127.0.0.1:${port}/rpc`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-bridge-token': token(),
    },
    body: JSON.stringify({ op, ...payload }),
  });
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { ok: false, error: text.trim() || `HTTP ${response.status}` };
  }
  if (!response.ok || data.ok === false) {
    fail(data.error ?? `bridge request failed (HTTP ${response.status})`);
  }
  return data;
}

async function main() {
  const [group, action, ...rest] = process.argv.slice(2);
  if (group === 'channels' && action === 'status') {
    const data = await rpc('status', {});
    process.stdout.write(`${JSON.stringify({
      channels: data.channels,
      eventLoop: data.eventLoop,
    })}\n`);
    return;
  }
  if (group === 'message' && action === 'send') {
    const flags = parseFlags(rest);
    const target = flags.target;
    const message = flags.message ?? '';
    if (!target) fail('message send requires --target');
    if (flags.media) {
      await rpc('sendMedia', {
        target,
        mediaPath: flags.media,
        caption: message,
      });
    } else {
      await rpc('sendText', { target, text: String(message) });
    }
    if (flags.json) {
      process.stdout.write(`${JSON.stringify({ ok: true })}\n`);
    } else {
      process.stdout.write('ok\n');
    }
    return;
  }
  fail(`unsupported command: ${process.argv.slice(2).join(' ')}`);
}

main().catch((error) => {
  fail(error instanceof Error ? error.message : String(error));
});
