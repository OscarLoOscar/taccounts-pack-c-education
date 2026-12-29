import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const OLLAMA = process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434';
const IMAGE =
  process.env.TEST_IMAGE ??
  path.join(os.homedir(), '.claude/meta-assistant/last-shot.png');
const MODELS = ['gpt-oss:120b', 'qwen3-vl:8b-instruct'];
const MAX_WAIT_MS = 4 * 60 * 60 * 1000;
const START = Date.now();

function log(message) {
  console.log(`[${new Date().toISOString()}] ${message}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function tags() {
  const response = await fetch(`${OLLAMA}/api/tags`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`GET /api/tags -> ${response.status}`);
  }
  return response.json();
}

async function waitForModels() {
  while (Date.now() - START < MAX_WAIT_MS) {
    try {
      const data = await tags();
      const names = new Set((data.models ?? []).map((model) => model.name));
      const missing = MODELS.filter((name) => !names.has(name));
      if (!missing.length) {
        log(`models ready: ${MODELS.join(', ')}`);
        return;
      }
      log(`waiting for: ${missing.join(', ')}`);
    } catch (error) {
      log(`tags error: ${error instanceof Error ? error.message : error}`);
    }
    await sleep(30_000);
  }
  throw new Error('Timed out waiting for models to download.');
}

async function generate(model, prompt, images) {
  const body = {
    model,
    prompt,
    stream: false,
    options: { temperature: 0, num_predict: 256 },
  };
  if (images) {
    body.images = images;
  }
  const response = await fetch(`${OLLAMA}/api/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(600_000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${model} -> ${response.status}: ${text.slice(0, 500)}`);
  }
  return JSON.parse(text);
}

await waitForModels();

log('loading gpt-oss:120b (this may take a few minutes)...');
const gpt = await generate(
  'gpt-oss:120b',
  'Reply with exactly: GPT_OSS_OK',
);
log(`GPT_OSS response: ${JSON.stringify(gpt.response)}`);
if (typeof gpt.response !== 'string' || gpt.response.trim().length === 0) {
  throw new Error('gpt-oss returned an empty response.');
}
if (!gpt.response.includes('GPT_OSS_OK')) {
  log('GPT_OSS warning: exact marker not found, but the model returned a response.');
}

if (!fs.existsSync(IMAGE)) {
  throw new Error(`Test image not found: ${IMAGE}`);
}
const imageBase64 = fs.readFileSync(IMAGE).toString('base64');
log('loading qwen3-vl:8b-instruct and reading a test image...');
const vision = await generate(
  'qwen3-vl:8b-instruct',
  'Describe this image in one short sentence.',
  [imageBase64],
);
log(`QWEN3_VL response: ${JSON.stringify(vision.response)}`);
if (typeof vision.response !== 'string' || vision.response.trim().length === 0) {
  throw new Error('qwen3-vl returned an empty response.');
}

log('MODEL_LOAD_TEST_OK');
