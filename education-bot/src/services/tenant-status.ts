import fs from 'node:fs';
import path from 'node:path';
import { openDatabase } from '../db/connection.ts';
import { companyDbPath, type ProjectPaths } from '../lib/paths.ts';
import { DROPBOX_SERVICE_COMPANY } from '../config.ts';
import { getDropboxConnection } from '../dropbox/connection.ts';
import {
  getCompanyByCode,
  listCompanies,
  type CompanyRow,
} from '../repositories/platform-repo.ts';
import type { Db } from '../db/connection.ts';

export type TenantCheck = {
  key: string;
  label: string;
  ok: boolean;
  required: boolean;
  detail: string;
};

export type TenantStatus = {
  company: {
    code: string;
    companyNo: string | null;
    legalName: string;
    displayName: string | null;
    status: string;
    bankConfigured: boolean;
    fiscalYearStartMonth: number;
  };
  group: {
    bound: boolean;
    groupJid: string | null;
    onboardingCompleted: boolean;
    onboardingCompletedAt: string | null;
  };
  dropbox: {
    serviceCompany: string;
    connected: boolean;
    rootPath: string | null;
  };
  data: {
    parties: number;
    quotations: number;
    invoices: number;
    pendingUploads: number;
  };
  backup: {
    latestLocalBackup: string | null;
    ageHours: number | null;
  };
  checks: TenantCheck[];
  ready: boolean;
  nextSteps: string[];
};

function count(db: Db, sql: string): number {
  try {
    const row = db.prepare(sql).get() as { total: number } | undefined;
    return row?.total ?? 0;
  } catch {
    return 0;
  }
}

function latestBackup(
  root: string,
  companyCode: string,
): { file: string; ageHours: number } | null {
  const directory = path.join(
    root,
    'companies',
    companyCode,
    'backups',
  );
  try {
    const files = fs
      .readdirSync(directory)
      .filter((name) => name.endsWith('.db.enc'))
      .map((name) => {
        const file = path.join(directory, name);
        return { file, mtimeMs: fs.statSync(file).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    const latest = files[0];
    if (!latest) return null;
    return {
      file: latest.file,
      ageHours: Math.round(
        ((Date.now() - latest.mtimeMs) / 3_600_000) * 10,
      ) / 10,
    };
  } catch {
    return null;
  }
}

export function getTenantStatus(
  paths: ProjectPaths,
  platformDb: Db,
  company: CompanyRow,
): TenantStatus {
  const dbPath = companyDbPath(paths.root, company.code);
  let db: Db | null = null;
  try {
    db = openDatabase(dbPath);
    const group = platformDb
      .prepare(
        `SELECT group_jid, status, onboarding_completed_at
         FROM group_bindings
         WHERE company_id = ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(company.id) as
      | {
          group_jid: string;
          status: string;
          onboarding_completed_at: string | null;
        }
      | undefined;
    const serviceCompany = getCompanyByCode(
      platformDb,
      DROPBOX_SERVICE_COMPANY,
    );
    const dropbox = serviceCompany
      ? getDropboxConnection(platformDb, serviceCompany.id)
      : undefined;
    const backup = latestBackup(paths.root, company.code);
    const bankConfigured = Boolean(
      company.bank_name ||
        company.bank_account_name ||
        company.bank_account_number ||
        company.fps_id,
    );
    const pendingUploads = count(
      db,
      `SELECT COUNT(*) AS total FROM upload_items
       WHERE status IN ('needs_review', 'ready_to_confirm')`,
    );
    const checks: TenantCheck[] = [
      {
        key: 'name',
        label: '公司名稱',
        ok: Boolean(company.legal_name?.trim()),
        required: true,
        detail: company.legal_name,
      },
      {
        key: 'number',
        label: '公司號',
        ok: Boolean(company.company_no),
        required: true,
        detail: company.company_no ?? '未設定',
      },
      {
        key: 'bank',
        label: '銀行資料',
        ok: bankConfigured,
        required: false,
        detail: bankConfigured ? '已設定' : '未設定（可後補）',
      },
      {
        key: 'group',
        label: 'Group 綁定',
        ok: Boolean(group && group.status === 'active'),
        required: true,
        detail: group?.group_jid ?? '未綁定',
      },
      {
        key: 'onboarding',
        label: 'Group onboarding',
        ok: Boolean(group?.onboarding_completed_at),
        required: true,
        detail: group?.onboarding_completed_at ?? '未完成',
      },
      {
        key: 'dropbox',
        label: 'THE Y Dropbox',
        ok: Boolean(dropbox && dropbox.status === 'active'),
        required: true,
        detail: dropbox?.root_path ?? '未連接',
      },
      {
        key: 'backup',
        label: '最近備份',
        ok: Boolean(backup && backup.ageHours !== null && backup.ageHours <= 36),
        required: false,
        detail: backup
          ? `${backup.ageHours} 小時前`
          : '未找到 local backup',
      },
    ];
    const nextSteps: string[] = [];
    if (!company.company_no) {
      nextSteps.push(`/company ${company.code} number set 001`);
    }
    if (!bankConfigured) {
      nextSteps.push(
        `/company ${company.code} bank set --bank-name "..." --account-name "..." --account-number "..."`,
      );
    }
    if (!group || group.status !== 'active') {
      nextSteps.push(
        `/group bind ${company.code}`,
      );
    } else if (!group.onboarding_completed_at) {
      nextSteps.push('公司名稱：' + company.legal_name);
    }
    if (!dropbox || dropbox.status !== 'active') {
      nextSteps.push('acc dropbox connect --service');
    }
    if (!backup || (backup.ageHours ?? 999) > 36) {
      nextSteps.push('等待 daily backup 或手動 acc dropbox backup --company ... --service');
    }
    return {
      company: {
        code: company.code,
        companyNo: company.company_no,
        legalName: company.legal_name,
        displayName: company.display_name,
        status: company.status,
        bankConfigured,
        fiscalYearStartMonth: company.fiscal_year_start_month,
      },
      group: {
        bound: Boolean(group && group.status === 'active'),
        groupJid: group?.group_jid ?? null,
        onboardingCompleted: Boolean(
          group?.onboarding_completed_at,
        ),
        onboardingCompletedAt: group?.onboarding_completed_at ?? null,
      },
      dropbox: {
        serviceCompany: DROPBOX_SERVICE_COMPANY,
        connected: Boolean(dropbox && dropbox.status === 'active'),
        rootPath: dropbox?.root_path ?? null,
      },
      data: {
        parties: count(db, 'SELECT COUNT(*) AS total FROM parties'),
        quotations: count(
          db,
          'SELECT COUNT(*) AS total FROM quotations',
        ),
        invoices: count(db, 'SELECT COUNT(*) AS total FROM invoices'),
        pendingUploads,
      },
      backup: {
        latestLocalBackup: backup?.file ?? null,
        ageHours: backup?.ageHours ?? null,
      },
      checks,
      ready: checks
        .filter((check) => check.required)
        .every((check) => check.ok),
      nextSteps,
    };
  } finally {
    db?.close();
  }
}

export function listTenantStatuses(
  paths: ProjectPaths,
  platformDb: Db,
): TenantStatus[] {
  return listCompanies(platformDb).map((company) =>
    getTenantStatus(paths, platformDb, company),
  );
}
