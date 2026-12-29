import { getProjectPaths } from './lib/paths.ts';

export const ENV = process.env.LOBSTER_ENV ?? 'test';
export const paths = getProjectPaths();

export const TEST_COMPANY_CODE =
  process.env.TEST_COMPANY_CODE ?? 'TEST01';
export const TEST_COMPANY_NAME =
  process.env.TEST_COMPANY_NAME ?? 'openclaw_account';
export const TEST_WHATSAPP_ACCOUNT_ID =
  process.env.TEST_WHATSAPP_ACCOUNT_ID ?? 'test01';
export const TEST_WHATSAPP_NUMBER = (
  process.env.TEST_WHATSAPP_NUMBER ?? ''
).replace(/[^\d+]/g, '');

export const OLLAMA_BASE_URL =
  process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434';
export const TEXT_MODEL = process.env.TEXT_MODEL ?? 'gpt-oss:120b';
export const VISION_MODEL = process.env.VISION_MODEL ?? 'qwen3-vl:8b-instruct';

export const DROPBOX_APP_KEY = process.env.DROPBOX_APP_KEY ?? '';
export const DROPBOX_APP_SECRET = process.env.DROPBOX_APP_SECRET ?? '';
export const DROPBOX_REDIRECT_URI =
  process.env.DROPBOX_REDIRECT_URI ??
  'http://127.0.0.1:53682/dropbox/callback';
export const DROPBOX_TEST_ROOT =
  process.env.DROPBOX_TEST_ROOT ?? '/Apps/LobsterAccounting-Test';
export const DROPBOX_SERVICE_COMPANY =
  process.env.DROPBOX_SERVICE_COMPANY ?? TEST_COMPANY_CODE;
