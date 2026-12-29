import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import path from 'node:path';
import type { Db } from '../db/connection.ts';
import { getOrCreateSecretKey } from '../lib/env-file.ts';
import { encryptString } from '../lib/crypto.ts';
import type { CompanyRow } from '../repositories/platform-repo.ts';
import type { ProjectPaths } from '../lib/paths.ts';
import { DropboxClient, DropboxError } from './client.ts';
import {
  saveDropboxConnection,
  type DropboxConnectionRow,
} from './connection.ts';
import {
  getDropboxAppKey,
  getDropboxAppSecret,
  getDropboxRedirectUri,
  getDropboxRefreshToken,
  getDropboxTestRoot,
} from './config.ts';
import { companyRoot } from './paths.ts';

export type DropboxOAuthResult = {
  accountId: string;
  displayName: string;
  email: string;
  rootPath: string;
  connection: DropboxConnectionRow;
};

type TokenResponse = {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  account_id?: string;
  token_type?: string;
};

function base64Url(buffer: Buffer): string {
  return buffer
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

function openBrowser(url: string): void {
  try {
    if (process.platform === 'darwin') {
      execFile('open', [url]);
    } else if (process.platform === 'linux') {
      execFile('xdg-open', [url]);
    }
  } catch {
    // The URL is printed below; opening the browser is best-effort.
  }
}

function errorSummary(body: string): string {
  try {
    const parsed = JSON.parse(body) as {
      error_summary?: string;
      error_description?: string;
      error?: string;
    };
    return (
      parsed.error_summary ??
      parsed.error_description ??
      parsed.error ??
      body.slice(0, 300)
    );
  } catch {
    return body.slice(0, 300) || 'Unknown Dropbox OAuth error';
  }
}

export async function exchangeCodeForTokens(input: {
  appKey: string;
  appSecret?: string;
  redirectUri: string;
  code: string;
  codeVerifier: string;
  fetchImpl?: typeof fetch;
}): Promise<TokenResponse> {
  const fetchImpl =
    input.fetchImpl ?? ((url, init) => fetch(url, init));
  const body = new URLSearchParams({
    code: input.code,
    grant_type: 'authorization_code',
    client_id: input.appKey,
    redirect_uri: input.redirectUri,
    code_verifier: input.codeVerifier,
  });
  if (input.appSecret) {
    body.set('client_secret', input.appSecret);
  }

  const response = await fetchImpl(
    'https://api.dropboxapi.com/oauth2/token',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
      },
      body,
    },
  );

  if (!response.ok) {
    const text = await response.text();
    throw new DropboxError(response.status, errorSummary(text));
  }
  return (await response.json()) as TokenResponse;
}

async function connectWithRefreshToken(input: {
  company: CompanyRow;
  platformDb: Db;
  paths: ProjectPaths;
}): Promise<DropboxOAuthResult> {
  const appKey = getDropboxAppKey();
  const appSecret = getDropboxAppSecret();
  const refreshToken = getDropboxRefreshToken();
  if (!appKey || !refreshToken) {
    throw new Error(
      'DROPBOX_CLIENT_ID (or DROPBOX_APP_KEY) and DROPBOX_REFRESH_TOKEN are required.',
    );
  }

  const client = new DropboxClient({
    appKey,
    appSecret,
    refreshToken,
  });
  const account = await client.getCurrentAccount();
  const secretKey = getOrCreateSecretKey(
    path.join(input.paths.root, '.env'),
  );
  const encryptedRefreshToken = encryptString(
    refreshToken,
    secretKey,
  );
  const rootPath = companyRoot(
    getDropboxTestRoot(),
    input.company.code,
  );

  saveDropboxConnection(input.platformDb, {
    companyId: input.company.id,
    accountId: account.account_id,
    encryptedRefreshToken,
    rootPath,
  });

  const connection = input.platformDb
    .prepare('SELECT * FROM dropbox_connections WHERE company_id = ?')
    .get(input.company.id) as DropboxConnectionRow;

  return {
    accountId: account.account_id,
    displayName: account.name.display_name,
    email: account.email,
    rootPath,
    connection,
  };
}

export async function connectDropbox(input: {
  company: CompanyRow;
  platformDb: Db;
  paths: ProjectPaths;
  quiet?: boolean;
}): Promise<DropboxOAuthResult> {
  if (getDropboxRefreshToken()) {
    if (!input.quiet) {
      console.log(
        'Using DROPBOX_REFRESH_TOKEN from .env (no browser OAuth needed).',
      );
    }
    return connectWithRefreshToken(input);
  }

  const appKey = getDropboxAppKey();
  const appSecret = getDropboxAppSecret();
  const redirectUri = getDropboxRedirectUri();
  const testRoot = getDropboxTestRoot();

  if (!appKey) {
    throw new Error(
      'Set DROPBOX_CLIENT_ID (or DROPBOX_APP_KEY) in .env first.',
    );
  }
  if (!redirectUri) {
    throw new Error('Set DROPBOX_REDIRECT_URI in .env first.');
  }

  let redirect: URL;
  try {
    redirect = new URL(redirectUri);
  } catch {
    throw new Error(`Invalid DROPBOX_REDIRECT_URI: ${redirectUri}`);
  }
  if (!['127.0.0.1', 'localhost'].includes(redirect.hostname)) {
    throw new Error(
      'DROPBOX_REDIRECT_URI must use 127.0.0.1 or localhost for this local OAuth flow.',
    );
  }
  if (!redirect.port) {
    throw new Error(
      'DROPBOX_REDIRECT_URI must include an explicit port (e.g. :53682).',
    );
  }

  const codeVerifier = base64Url(randomBytes(64));
  const codeChallenge = base64Url(
    createHash('sha256').update(codeVerifier).digest(),
  );
  const state = base64Url(randomBytes(24));
  const authorizeUrl = new URL('https://www.dropbox.com/oauth2/authorize');
  authorizeUrl.searchParams.set('client_id', appKey);
  authorizeUrl.searchParams.set('response_type', 'code');
  authorizeUrl.searchParams.set('redirect_uri', redirectUri);
  authorizeUrl.searchParams.set('code_challenge', codeChallenge);
  authorizeUrl.searchParams.set('code_challenge_method', 'S256');
  authorizeUrl.searchParams.set('token_access_type', 'offline');
  authorizeUrl.searchParams.set('state', state);

  if (!input.quiet) {
    console.log('');
    console.log('Dropbox app settings:');
    console.log(`  Redirect URI: ${redirectUri}`);
    console.log(
      '  Scopes: account_info.read, files.content.read, files.content.write, files.metadata.read, files.metadata.write',
    );
    console.log('');
    console.log('Opening Dropbox authorization page...');
    console.log(
      `If the browser did not open, visit:\n${authorizeUrl.toString()}`,
    );
    console.log('Waiting up to 15 minutes for you to click Allow.');
    console.log('');
  }

  const code = await new Promise<string>((resolve, reject) => {
    let settled = false;
    const server = createServer((request, response) => {
      const requestUrl = new URL(
        request.url ?? '/',
        `http://127.0.0.1:${redirect.port}`,
      );
      if (requestUrl.pathname !== redirect.pathname) {
        response.statusCode = 404;
        response.end('Not found');
        return;
      }

      const error = requestUrl.searchParams.get('error');
      const returnedState = requestUrl.searchParams.get('state');
      const returnedCode = requestUrl.searchParams.get('code');

      // Browsers may probe the callback URL (favicon, prefetch, etc.).
      // Ignore anything that is not an OAuth result.
      if (!error && !returnedCode) {
        response.statusCode = 202;
        response.end('Waiting for Dropbox authorization...');
        return;
      }

      if (error) {
        if (returnedState && returnedState !== state) {
          console.log('Ignoring Dropbox callback with mismatched state.');
          response.statusCode = 400;
          response.end('State mismatch.');
          return;
        }
        response.statusCode = 400;
        response.end('Dropbox authorization failed. You can close this window.');
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          server.close();
          reject(
            new Error(
              requestUrl.searchParams.get('error_description') ?? error,
            ),
          );
        }
        return;
      }

      if (returnedState !== state) {
        // Do not kill the real flow just because a stale/malicious request
        // hit the local callback with the wrong state.
        console.log('Ignoring Dropbox callback with mismatched state.');
        response.statusCode = 400;
        response.end('State mismatch.');
        return;
      }

      if (!returnedCode) {
        response.statusCode = 400;
        response.end('Missing authorization code.');
        return;
      }

      response.statusCode = 200;
      response.setHeader('content-type', 'text/html; charset=utf-8');
      response.end(
        '<html><body><h2>Dropbox connected</h2><p>You can close this window and return to the terminal.</p></body></html>',
      );
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        server.close();
        resolve(returnedCode);
      }
    });

    server.on('error', (error) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    });

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        server.close();
        reject(
          new Error(
            'Timed out waiting for Dropbox authorization (15 minutes).',
          ),
        );
      }
    }, 15 * 60 * 1000);

    server.listen(Number(redirect.port), '127.0.0.1', () => {
      openBrowser(authorizeUrl.toString());
    });
  });

  const tokens = await exchangeCodeForTokens({
    appKey,
    appSecret,
    redirectUri,
    code,
    codeVerifier,
  });

  if (!tokens.refresh_token) {
    throw new Error(
      'Dropbox did not return a refresh token. Make sure the app has token_access_type=offline and offline access is allowed.',
    );
  }

  const client = new DropboxClient({
    appKey,
    appSecret,
    accessToken: tokens.access_token,
  });
  const account = await client.getCurrentAccount();

  const secretKey = getOrCreateSecretKey(
    path.join(input.paths.root, '.env'),
  );
  const encryptedRefreshToken = encryptString(
    tokens.refresh_token,
    secretKey,
  );
  const rootPath = companyRoot(testRoot, input.company.code);

  saveDropboxConnection(input.platformDb, {
    companyId: input.company.id,
    accountId: account.account_id,
    encryptedRefreshToken,
    rootPath,
  });

  const connection = input.platformDb
    .prepare('SELECT * FROM dropbox_connections WHERE company_id = ?')
    .get(input.company.id) as DropboxConnectionRow;

  return {
    accountId: account.account_id,
    displayName: account.name.display_name,
    email: account.email,
    rootPath,
    connection,
  };
}
