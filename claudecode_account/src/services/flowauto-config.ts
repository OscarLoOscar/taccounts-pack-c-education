import type { Db } from '../db/connection.ts';
import { nowISO } from '../lib/dates.ts';
import { decryptString, encryptString } from '../lib/crypto.ts';

export type IntegrationConfigRow = {
  company_id: string;
  provider: string;
  base_url: string;
  external_company_code: string | null;
  remote_company_id: string | null;
  key_id: string;
  secret_encrypted: string;
  webhook_url: string | null;
  notify_account: string;
  notify_target: string | null;
  enabled: number;
  require_approval: number;
  created_at: string;
  updated_at: string;
};

export type IntegrationConfig = Omit<
  IntegrationConfigRow,
  'secret_encrypted'
> & {
  secret: string;
};

export type PublicIntegrationConfig = Omit<
  IntegrationConfigRow,
  'secret_encrypted'
>;

export function secretKey(): string {
  const key = process.env.LOBSTER_SECRET_KEY ?? '';
  if (!key) {
    throw new Error('LOBSTER_SECRET_KEY is required for integration secrets.');
  }
  return key;
}

export function getIntegrationConfigRow(
  platformDb: Db,
  companyId: string,
): IntegrationConfigRow | undefined {
  return platformDb
    .prepare(
      'SELECT * FROM company_integrations WHERE company_id = ?',
    )
    .get(companyId) as IntegrationConfigRow | undefined;
}

/** Returns decrypted runtime config, or null when not configured/disabled. */
export function getIntegrationConfig(
  platformDb: Db,
  companyId: string,
  options: { allowDisabled?: boolean } = {},
): IntegrationConfig | null {
  const row = getIntegrationConfigRow(platformDb, companyId);
  if (!row) return null;
  if (!row.enabled && !options.allowDisabled) return null;
  return {
    ...row,
    secret: decryptString(row.secret_encrypted, secretKey()),
  };
}

export function publicIntegrationConfig(
  row: IntegrationConfigRow,
): PublicIntegrationConfig {
  const { secret_encrypted: _secret, ...rest } = row;
  void _secret;
  return rest;
}

export function saveIntegrationConfig(
  platformDb: Db,
  input: {
    companyId: string;
    baseUrl: string;
    keyId: string;
    secret?: string;
    externalCompanyCode?: string | null;
    remoteCompanyId?: string | null;
    webhookUrl?: string | null;
    notifyAccount?: string;
    notifyTarget?: string | null;
    enabled?: boolean;
    requireApproval?: boolean;
  },
): PublicIntegrationConfig {
  const now = nowISO();
  const existing = getIntegrationConfigRow(platformDb, input.companyId);
  const baseUrl = input.baseUrl.replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(baseUrl)) {
    throw new Error('baseUrl must start with http:// or https://');
  }
  let secretEncrypted = existing?.secret_encrypted ?? '';
  if (input.secret !== undefined && input.secret !== '') {
    secretEncrypted = encryptString(input.secret, secretKey());
  }
  if (!secretEncrypted) {
    throw new Error('secret is required when creating integration config.');
  }
  const enabled =
    input.enabled === undefined
      ? (existing?.enabled ?? 1)
      : input.enabled
        ? 1
        : 0;
  const requireApproval =
    input.requireApproval === undefined
      ? (existing?.require_approval ?? 0)
      : input.requireApproval
        ? 1
        : 0;
  if (existing) {
    platformDb
      .prepare(
        `UPDATE company_integrations SET
           base_url = ?, external_company_code = ?, remote_company_id = ?,
           key_id = ?, secret_encrypted = ?, webhook_url = ?,
           notify_account = ?, notify_target = ?, enabled = ?,
           require_approval = ?, updated_at = ?
         WHERE company_id = ?`,
      )
      .run(
        baseUrl,
        input.externalCompanyCode !== undefined
          ? input.externalCompanyCode
          : existing.external_company_code,
        input.remoteCompanyId !== undefined
          ? input.remoteCompanyId
          : existing.remote_company_id,
        input.keyId,
        secretEncrypted,
        input.webhookUrl !== undefined
          ? input.webhookUrl
          : existing.webhook_url,
        input.notifyAccount ?? existing.notify_account,
        input.notifyTarget !== undefined
          ? input.notifyTarget
          : existing.notify_target,
        enabled,
        requireApproval,
        now,
        input.companyId,
      );
  } else {
    platformDb
      .prepare(
        `INSERT INTO company_integrations
           (company_id, provider, base_url, external_company_code,
            remote_company_id, key_id, secret_encrypted, webhook_url,
            notify_account, notify_target, enabled, require_approval,
            created_at, updated_at)
         VALUES (?, 'flowauto', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.companyId,
        baseUrl,
        input.externalCompanyCode ?? null,
        input.remoteCompanyId ?? null,
        input.keyId,
        secretEncrypted,
        input.webhookUrl ?? null,
        input.notifyAccount ?? 'test01',
        input.notifyTarget ?? null,
        enabled,
        requireApproval,
        now,
        now,
      );
  }
  return publicIntegrationConfig(
    getIntegrationConfigRow(platformDb, input.companyId)!,
  );
}
