import type { Db } from '../db/connection.ts';
import { nowISO } from '../lib/dates.ts';
import { decryptString } from '../lib/crypto.ts';
import {
  getCompanyByCode,
  type CompanyRow,
} from '../repositories/platform-repo.ts';
import { DropboxClient, type FetchLike } from './client.ts';
import { DROPBOX_SERVICE_COMPANY } from '../config.ts';
import {
  getDropboxAppKey,
  getDropboxAppSecret,
} from './config.ts';

export type DropboxConnectionRow = {
  company_id: string;
  dropbox_account_id: string;
  encrypted_refresh_token: string;
  root_path: string;
  status: string;
  connected_at: string;
};

export function getDropboxConnection(
  platformDb: Db,
  companyId: string,
): DropboxConnectionRow | undefined {
  return platformDb
    .prepare('SELECT * FROM dropbox_connections WHERE company_id = ?')
    .get(companyId) as DropboxConnectionRow | undefined;
}

export function saveDropboxConnection(
  platformDb: Db,
  input: {
    companyId: string;
    accountId: string;
    encryptedRefreshToken: string;
    rootPath: string;
  },
): void {
  platformDb
    .prepare(
      `INSERT INTO dropbox_connections
         (company_id, dropbox_account_id, encrypted_refresh_token,
          root_path, status, connected_at)
       VALUES (?, ?, ?, ?, 'active', ?)
       ON CONFLICT(company_id) DO UPDATE SET
         dropbox_account_id = excluded.dropbox_account_id,
         encrypted_refresh_token = excluded.encrypted_refresh_token,
         root_path = excluded.root_path,
         status = 'active',
         connected_at = excluded.connected_at`,
    )
    .run(
      input.companyId,
      input.accountId,
      input.encryptedRefreshToken,
      input.rootPath,
      nowISO(),
    );
}

export function deleteDropboxConnection(
  platformDb: Db,
  companyId: string,
): void {
  platformDb
    .prepare('DELETE FROM dropbox_connections WHERE company_id = ?')
    .run(companyId);
}

export function createDropboxClientForCompany(input: {
  platformDb: Db;
  company: CompanyRow;
  fetchImpl?: FetchLike;
}): { client: DropboxClient; connection: DropboxConnectionRow } {
  const appKey = getDropboxAppKey();
  const appSecret = getDropboxAppSecret();
  const secretKey = process.env.LOBSTER_SECRET_KEY?.trim();
  if (!appKey) {
    throw new Error(
      'DROPBOX_CLIENT_ID (or DROPBOX_APP_KEY) must be set in .env.',
    );
  }
  if (!secretKey) {
    throw new Error(
      'LOBSTER_SECRET_KEY is missing. Run: acc dropbox connect --company <code>',
    );
  }

  const connection = getDropboxConnection(
    input.platformDb,
    input.company.id,
  );
  if (!connection || connection.status !== 'active') {
    throw new Error(
      `Dropbox is not connected for ${input.company.code}. Run: acc dropbox connect --company ${input.company.code}`,
    );
  }

  const refreshToken = decryptString(
    connection.encrypted_refresh_token,
    secretKey,
  );
  const client = new DropboxClient({
    appKey,
    appSecret,
    refreshToken,
    fetchImpl: input.fetchImpl,
  });
  return { client, connection };
}

/**
 * Dropbox for the shared 政行助手 / BOT service account.
 * Client-company folders live under /companies/<CODE> in this account.
 */
export function createServiceDropboxClient(
  platformDb: Db,
  serviceCode = DROPBOX_SERVICE_COMPANY,
  fetchImpl?: FetchLike,
): {
  client: DropboxClient;
  connection: DropboxConnectionRow;
  serviceCompany: CompanyRow;
  serviceBaseRoot: string;
} {
  const company = getCompanyByCode(platformDb, serviceCode);
  if (!company) {
    throw new Error(
      `Service company not found: ${serviceCode}. Run: acc company ensure --code ${serviceCode}`,
    );
  }
  const result = createDropboxClientForCompany({
    platformDb,
    company,
    fetchImpl,
  });
  const rawRoot = result.connection.root_path.replace(/\/+$/, '') || '/';
  const suffix = `/companies/${company.code}`;
  let serviceBaseRoot = rawRoot;
  if (rawRoot.toLowerCase().endsWith(suffix.toLowerCase())) {
    serviceBaseRoot =
      rawRoot.slice(0, -suffix.length) || '/';
  } else if (
    rawRoot.toLowerCase().endsWith('/companies')
  ) {
    serviceBaseRoot =
      rawRoot.slice(0, -'/companies'.length) || '/';
  }
  return {
    ...result,
    serviceCompany: company,
    serviceBaseRoot,
  };
}
