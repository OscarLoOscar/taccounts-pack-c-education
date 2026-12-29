import fs from 'node:fs';
import path from 'node:path';
import { openDatabase, type Db } from '../db/connection.ts';
import { companyDbPath, type ProjectPaths } from '../lib/paths.ts';
import { DROPBOX_SERVICE_COMPANY } from '../config.ts';
import { getDropboxConnection } from '../dropbox/connection.ts';
import {
  getCompanyByCode,
  listCompanies,
} from '../repositories/platform-repo.ts';

export type MonitorCompany = {
  code: string;
  companyNo: string | null;
  legalName: string;
  pendingUploads: number;
  backupAgeHours: number | null;
};

export type MonitorStatus = {
  checkedAt: string;
  daily: {
    status: 'ok' | 'failed' | 'missing';
    finishedAt: string | null;
    ageHours: number | null;
    failed: number;
  };
  restore: {
    status: string;
    finishedAt: string | null;
    ageDays: number | null;
    report: string | null;
  };
  disk: {
    freeGb: number | null;
  };
  dropbox: {
    serviceCompany: string;
    connected: boolean;
    rootPath: string | null;
  };
  companies: MonitorCompany[];
  alerts: {
    count: number;
    recent: string[];
    entries: Array<{
      ts: string;
      severity: string;
      source: string;
      message: string;
    }>;
  };
  checks: Array<{
    key: string;
    ok: boolean;
    detail: string;
  }>;
};

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

function ageHours(mtimeMs: number): number {
  return Math.round(((Date.now() - mtimeMs) / 3_600_000) * 10) / 10;
}

function latestEncryptedBackup(directory: string): {
  file: string;
  ageHours: number;
} | null {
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
      ageHours: ageHours(latest.mtimeMs),
    };
  } catch {
    return null;
  }
}

function countPending(db: Db): number {
  try {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS total FROM upload_items
         WHERE status IN ('needs_review', 'ready_to_confirm')`,
      )
      .get() as { total: number } | undefined;
    return row?.total ?? 0;
  } catch {
    return 0;
  }
}

function latestRestoreReport(
  root: string,
): { file: string; data: Record<string, unknown> } | null {
  const directory = path.join(root, 'logs');
  try {
    const files = fs
      .readdirSync(directory)
      .filter(
        (name) =>
          name.startsWith('restore-drill-') &&
          name.endsWith('.json'),
      )
      .map((name) => {
        const file = path.join(directory, name);
        return { file, mtimeMs: fs.statSync(file).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    const latest = files[0];
    if (!latest) return null;
    const data = readJson<Record<string, unknown>>(latest.file);
    if (!data) return null;
    return { file: latest.file, data };
  } catch {
    return null;
  }
}

function diskFreeGb(root: string): number | null {
  try {
    const stat = fs.statfsSync(root);
    return (
      Math.round(
        ((stat.bavail * stat.bsize) / 1024 ** 3) * 10,
      ) / 10
    );
  } catch {
    return null;
  }
}

export function getMonitorStatus(
  paths: ProjectPaths,
  platformDb: Db,
): MonitorStatus {
  const now = Date.now();
  const dailyFile = path.join(
    paths.root,
    'logs',
    'daily-status.json',
  );
  const dailyData = readJson<{
    status?: string;
    finishedAt?: string;
    failed?: number;
  }>(dailyFile);
  const dailyMtime = (() => {
    try {
      return fs.statSync(dailyFile).mtimeMs;
    } catch {
      return null;
    }
  })();

  const restore = latestRestoreReport(paths.root);
  const restoreFinishedAt =
    typeof restore?.data.finishedAt === 'string'
      ? restore.data.finishedAt
      : null;
  const restoreTime = restoreFinishedAt
    ? Date.parse(restoreFinishedAt)
    : restore
      ? fs.statSync(restore.file).mtimeMs
      : null;

  const serviceCompany = getCompanyByCode(
    platformDb,
    DROPBOX_SERVICE_COMPANY,
  );
  const dropbox = serviceCompany
    ? getDropboxConnection(platformDb, serviceCompany.id)
    : undefined;

  const companies = listCompanies(platformDb).map((company) => {
    const dbPath = companyDbPath(paths.root, company.code);
    let db: Db | null = null;
    let pendingUploads = 0;
    try {
      db = openDatabase(dbPath);
      pendingUploads = countPending(db);
    } catch {
      pendingUploads = 0;
    } finally {
      db?.close();
    }
    const backup = latestEncryptedBackup(
      path.join(
        paths.root,
        'companies',
        company.code,
        'backups',
      ),
    );
    return {
      code: company.code,
      companyNo: company.company_no,
      legalName: company.legal_name,
      pendingUploads,
      backupAgeHours: backup?.ageHours ?? null,
    };
  });

  let alertLines: string[] = [];
  try {
    alertLines = fs
      .readFileSync(
        path.join(paths.root, 'logs', 'alerts.log'),
        'utf8',
      )
      .trim()
      .split('\n')
      .filter(Boolean);
  } catch {
    alertLines = [];
  }
  let alertEntries: Array<{
    ts: string;
    severity: string;
    source: string;
    message: string;
  }> = [];
  try {
    alertEntries = fs
      .readFileSync(
        path.join(paths.root, 'logs', 'alerts.jsonl'),
        'utf8',
      )
      .trim()
      .split('\n')
      .filter(Boolean)
      .slice(-50)
      .map((line) => {
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>;
          return {
            ts: String(parsed.ts ?? ''),
            severity: String(parsed.severity ?? 'error'),
            source: String(parsed.source ?? 'unknown'),
            message: String(parsed.message ?? ''),
          };
        } catch {
          return {
            ts: '',
            severity: 'error',
            source: 'unknown',
            message: line,
          };
        }
      });
  } catch {
    alertEntries = [];
  }

  const dailyStatus =
    dailyData?.status === 'ok' || dailyData?.status === 'failed'
      ? dailyData.status
      : 'missing';
  const restoreStatus =
    typeof restore?.data.status === 'string'
      ? restore.data.status
      : 'missing';
  const freeGb = diskFreeGb(paths.root);
  const checks = [
    {
      key: 'daily',
      ok: dailyStatus === 'ok',
      detail:
        dailyStatus === 'missing'
          ? 'daily-status.json missing'
          : `${dailyStatus} (${dailyMtime ? ageHours(dailyMtime) : '-'}h ago)`,
    },
    {
      key: 'restore',
      ok: restoreStatus === 'ok',
      detail:
        restoreStatus === 'missing'
          ? 'no restore report'
          : `${restoreStatus} (${restore?.file ?? '-'})`,
    },
    {
      key: 'dropbox',
      ok: Boolean(dropbox && dropbox.status === 'active'),
      detail: dropbox?.root_path ?? 'not connected',
    },
    {
      key: 'disk',
      ok: freeGb !== null && freeGb >= 20,
      detail: freeGb === null ? 'unknown' : `${freeGb} GiB free`,
    },
  ];

  return {
    checkedAt: new Date(now).toISOString(),
    daily: {
      status: dailyStatus,
      finishedAt: dailyData?.finishedAt ?? null,
      ageHours: dailyMtime ? ageHours(dailyMtime) : null,
      failed: dailyData?.failed ?? 0,
    },
    restore: {
      status: restoreStatus,
      finishedAt: restoreFinishedAt,
      ageDays:
        restoreTime === null
          ? null
          : Math.round(
              ((now - restoreTime) / 86_400_000) * 10,
            ) / 10,
      report: restore?.file ?? null,
    },
    disk: {
      freeGb,
    },
    dropbox: {
      serviceCompany: DROPBOX_SERVICE_COMPANY,
      connected: Boolean(dropbox && dropbox.status === 'active'),
      rootPath: dropbox?.root_path ?? null,
    },
    companies,
    alerts: {
      count: alertEntries.length || alertLines.length,
      recent: alertLines.slice(-5),
      entries: alertEntries.slice(-5),
    },
    checks,
  };
}

export type MonitorIssue = {
  key: string;
  severity: 'error' | 'warning';
  message: string;
};

export function getMonitorIssues(
  status: MonitorStatus,
): MonitorIssue[] {
  const issues: MonitorIssue[] = [];
  if (status.daily.status === 'missing') {
    issues.push({
      key: 'daily.missing',
      severity: 'error',
      message: 'Daily job has never reported status.',
    });
  } else if (
    status.daily.status === 'failed' ||
    status.daily.ageHours === null ||
    status.daily.ageHours > 36
  ) {
    issues.push({
      key: 'daily.stale',
      severity: 'error',
      message: `Daily job is ${status.daily.status}, ${status.daily.ageHours ?? '-'}h old.`,
    });
  }
  if (status.restore.status === 'missing') {
    issues.push({
      key: 'restore.missing',
      severity: 'error',
      message: 'No restore drill report found.',
    });
  } else if (
    status.restore.status !== 'ok' ||
    status.restore.ageDays === null ||
    status.restore.ageDays > 8
  ) {
    issues.push({
      key: 'restore.stale',
      severity: 'error',
      message: `Restore drill is ${status.restore.status}, ${status.restore.ageDays ?? '-'}d old.`,
    });
  }
  for (const company of status.companies) {
    if (
      company.backupAgeHours === null ||
      company.backupAgeHours > 36
    ) {
      issues.push({
        key: `backup.${company.code}`,
        severity: 'error',
        message: `${company.code} backup is ${company.backupAgeHours ?? 'missing'}.`,
      });
    }
  }
  if (!status.dropbox.connected) {
    issues.push({
      key: 'dropbox.disconnected',
      severity: 'error',
      message: 'THE Y service Dropbox is not connected.',
    });
  }
  if (status.disk.freeGb === null || status.disk.freeGb < 20) {
    issues.push({
      key: 'disk.low',
      severity: 'error',
      message: `Disk free is ${status.disk.freeGb ?? 'unknown'} GiB.`,
    });
  }
  return issues;
}
