import http from 'node:http';
import type { Command } from 'commander';
import { paths } from '../config.ts';
import { openDatabase, type Db } from '../db/connection.ts';
import { runMigrations } from '../db/migrate.ts';
import { companyDbPath } from '../lib/paths.ts';
import { nowISO } from '../lib/dates.ts';
import { getCompanyByCode } from '../repositories/platform-repo.ts';
import {
  getIntegrationConfig,
  getIntegrationConfigRow,
  publicIntegrationConfig,
  saveIntegrationConfig,
} from '../services/flowauto-config.ts';
import { createFlowautoClient } from '../services/flowauto-client.ts';
import {
  backfillJournalOutbox,
  enqueueDocumentSync,
  fetchFlowautoAccounts,
  fetchFlowautoMembers,
  listOutbox,
  matchMemberByPhone,
  outboxStats,
  processFlowautoWebhook,
  processOutbox,
  syncApprovalStatuses,
  verifySync,
} from '../services/flowauto-sync.ts';
import { ensureCompany } from '../services/company-management.ts';

type CompanyContext = {
  platformDb: Db;
  companyDb: Db;
  companyId: string;
  companyCode: string;
  cleanup: () => void;
};

function openCompanyContext(companyCodeRaw: string): CompanyContext {
  const code = companyCodeRaw.toUpperCase();
  const platformDb = openDatabase(paths.platformDb);
  const platformMigrated = runMigrations(platformDb, 'platform');
  void platformMigrated;
  const company = getCompanyByCode(platformDb, code);
  if (!company) {
    platformDb.close();
    throw new Error(`Company not found: ${code}`);
  }
  const companyDb = openDatabase(companyDbPath(paths.root, code));
  runMigrations(companyDb, 'company');
  return {
    platformDb,
    companyDb,
    companyId: company.id,
    companyCode: code,
    cleanup: () => {
      companyDb.close();
      platformDb.close();
    },
  };
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function collectValues(value: string, previous: string[]): string[] {
  return [...previous, value];
}

export function registerFlowauto(program: Command): void {
  const sync = program
    .command('同步')
    .alias('sync')
    .description('同步至 flowauto.fit（TAccounts）整合 API');

  sync
    .command('設定')
    .alias('setup')
    .description('設定／更新公司 flowauto 整合憑證')
    .requiredOption('--company <code>')
    .requiredOption('--url <baseUrl>')
    .requiredOption('--key-id <keyId>')
    .option('--secret <secret>', 'API secret（更新時可省略以保留舊 secret）')
    .option('--external-code <code>')
    .option('--webhook-url <url>')
    .option('--notify-account <id>')
    .option('--notify-target <target>')
    .option('--require-approval', '要求 flowauto 批核後才入總帳')
    .option('--disable', '停用同步')
    .option('--enable', '啟用同步')
    .option('--fetch', '儲存後呼叫 /company 取得 remote company id')
    .option('--json', 'Output JSON')
    .action(async (options) => {
      const ctx = openCompanyContext(options.company);
      try {
        if (!getIntegrationConfigRow(ctx.platformDb, ctx.companyId) && !options.secret) {
          throw new Error('首次設定必須提供 --secret');
        }
        const existing = getIntegrationConfigRow(ctx.platformDb, ctx.companyId);
        const saved = saveIntegrationConfig(ctx.platformDb, {
          companyId: ctx.companyId,
          baseUrl: options.url,
          keyId: options.keyId,
          secret: options.secret,
          externalCompanyCode: options.externalCode,
          webhookUrl: options.webhookUrl,
          notifyAccount: options.notifyAccount,
          notifyTarget: options.notifyTarget,
          requireApproval: options.requireApproval
            ? true
            : existing?.require_approval
              ? true
              : false,
          enabled: options.disable
            ? false
            : options.enable
              ? true
              : undefined,
        });
        let fetched: Record<string, unknown> | null = null;
        if (options.fetch) {
          const config = getIntegrationConfig(ctx.platformDb, ctx.companyId, {
            allowDisabled: true,
          })!;
          const client = createFlowautoClient(config);
          const res = await client.getCompany();
          fetched = res.company ?? null;
          const remoteId =
            typeof fetched?.id === 'string' ? fetched.id : undefined;
          const remoteExternal =
            typeof fetched?.externalCompanyCode === 'string'
              ? fetched.externalCompanyCode
              : undefined;
          if (remoteId) {
            saveIntegrationConfig(ctx.platformDb, {
              companyId: ctx.companyId,
              baseUrl: options.url,
              keyId: options.keyId,
              remoteCompanyId: remoteId,
              externalCompanyCode: options.externalCode ?? remoteExternal,
            });
          }
        }
        const finalRow = publicIntegrationConfig(
          getIntegrationConfigRow(ctx.platformDb, ctx.companyId)!,
        );
        if (options.json) {
          printJson({ config: finalRow, fetched });
        } else {
          console.log(`✅ 已儲存整合設定：${finalRow.base_url}`);
          console.log(`   keyId: ${finalRow.key_id}`);
          console.log(`   remote company: ${finalRow.remote_company_id ?? '-'}`);
          console.log(`   enabled: ${finalRow.enabled ? 'yes' : 'no'}`);
        }
      } finally {
        ctx.cleanup();
      }
    });

  sync
    .command('對應')
    .alias('map')
    .description('設定或查看科目代碼對應（claudecode code -> flowauto code）')
    .requiredOption('--company <code>')
    .option('--set <source=target>', '可重複使用，例如 --set 1100=1120', collectValues, [])
    .option('--push', '推送對應到 flowauto')
    .option('--pull-remote', '列出 flowauto 科目表')
    .option('--json', 'Output JSON')
    .action(async (options) => {
      const ctx = openCompanyContext(options.company);
      try {
        const sets: string[] = options.set ?? [];
        const parsed: Array<{ sourceCode: string; targetCode: string }> = [];
        for (const pair of sets) {
          const [sourceCode, targetCode] = pair.split('=');
          if (!sourceCode || !targetCode) {
            throw new Error(`Invalid --set value: ${pair} (expected SRC=TARGET)`);
          }
          parsed.push({ sourceCode: sourceCode.trim(), targetCode: targetCode.trim() });
        }
        if (parsed.length) {
          const now = nowISO();
          ctx.companyDb.exec('BEGIN IMMEDIATE');
          try {
            const stmt = ctx.companyDb.prepare(
              `INSERT INTO account_mappings (source_code, target_code, updated_at)
               VALUES (?, ?, ?)
               ON CONFLICT(source_code) DO UPDATE SET
                 target_code = excluded.target_code,
                 updated_at = excluded.updated_at`,
            );
            for (const m of parsed) stmt.run(m.sourceCode, m.targetCode, now);
            ctx.companyDb.exec('COMMIT');
          } catch (error) {
            ctx.companyDb.exec('ROLLBACK');
            throw error;
          }
        }
        const localMappings = ctx.companyDb
          .prepare('SELECT source_code, target_code, updated_at FROM account_mappings ORDER BY source_code')
          .all();
        let pushed: unknown = null;
        let remoteAccounts: unknown = null;
        if (options.push && parsed.length) {
          const config = getIntegrationConfig(ctx.platformDb, ctx.companyId);
          if (!config) throw new Error('尚未設定 flowauto 整合');
          const client = createFlowautoClient(config);
          pushed = await client.putAccountMappings('claudecode', parsed);
        }
        if (options.pullRemote) {
          remoteAccounts = await fetchFlowautoAccounts(ctx.platformDb, ctx.companyId);
        }
        if (options.json) {
          printJson({ mappings: localMappings, pushed, remoteAccounts });
        } else {
          console.log('📋 本地科目對應（claudecode → flowauto）');
          if (!localMappings.length) console.log('  （未有對應）');
          for (const m of localMappings as Array<{ source_code: string; target_code: string }>) {
            console.log(`  ${m.source_code} → ${m.target_code}`);
          }
          if (pushed) console.log('✅ 已推送對應到 flowauto');
          if (remoteAccounts) {
            console.log('📋 flowauto 科目表：');
            for (const a of remoteAccounts as Array<{ code: string; name: string }>) {
              console.log(`  ${a.code} ${a.name}`);
            }
          }
        }
      } finally {
        ctx.cleanup();
      }
    });

  sync
    .command('狀態')
    .alias('status')
    .description('查看同步設定、outbox 統計與最近事件')
    .requiredOption('--company <code>')
    .option('--limit <n>', '顯示最近事件數量', '10')
    .option('--json', 'Output JSON')
    .action((options) => {
      const ctx = openCompanyContext(options.company);
      try {
        const row = getIntegrationConfigRow(ctx.platformDb, ctx.companyId);
        const stats = outboxStats(ctx.companyDb);
        const recent = listOutbox(ctx.companyDb, Number(options.limit) || 10);
        if (options.json) {
          printJson({
            configured: Boolean(row),
            config: row
              ? publicIntegrationConfig(row)
              : null,
            outbox: stats,
            recent,
          });
          return;
        }
        if (!row) {
          console.log('⚠️ 尚未設定 flowauto 整合。');
        } else {
          const cfg = publicIntegrationConfig(row);
          console.log(`🔗 flowauto: ${cfg.base_url}`);
          console.log(`   company: ${ctx.companyCode} → ${cfg.remote_company_id ?? '-'} (external: ${cfg.external_company_code ?? '-'})`);
          console.log(`   keyId: ${cfg.key_id}`);
          console.log(`   enabled: ${cfg.enabled ? 'yes' : 'no'}   requireApproval: ${cfg.require_approval ? 'yes' : 'no'}`);
          console.log(`   webhook: ${cfg.webhook_url ?? '-'}`);
          console.log(`   notify: ${cfg.notify_target ?? '-'}`);
        }
        console.log(`📦 Outbox: pending=${stats.pending} pending_approval=${stats.pending_approval} synced=${stats.synced} failed=${stats.failed} skipped=${stats.skipped}`);
        for (const ev of recent) {
          console.log(`  [${ev.status}] ${ev.event_type} ${ev.source_id}${ev.last_error ? ` — ${ev.last_error}` : ''}`);
        }
      } finally {
        ctx.cleanup();
      }
    });

  sync
    .command('執行')
    .alias('run')
    .description('推送 pending outbox 事件到 flowauto')
    .requiredOption('--company <code>')
    .option('--limit <n>', '每次處理上限', '25')
    .option('--retry-failed', '同時重試 failed 事件')
    .option('--actor <label>', 'x-external-actor（例如 WhatsApp 號碼）')
    .option('--json', 'Output JSON')
    .action(async (options) => {
      const ctx = openCompanyContext(options.company);
      try {
        const summary = await processOutbox({
          platformDb: ctx.platformDb,
          companyDb: ctx.companyDb,
          companyId: ctx.companyId,
          limit: Number(options.limit) || 25,
          retryFailed: Boolean(options.retryFailed),
          externalActor: options.actor,
        });
        if (options.json) {
          printJson(summary);
        } else {
          console.log(`✅ 處理 ${summary.processed} 件：synced=${summary.synced} pending_approval=${summary.pendingApproval} failed=${summary.failed}`);
          for (const e of summary.errors) {
            console.log(`  ❌ ${e.sourceId}: ${e.error}`);
          }
        }
        if (summary.failed > 0) process.exitCode = 1;
      } finally {
        ctx.cleanup();
      }
    });

  sync
    .command('對帳')
    .alias('verify')
    .description('比對 claudecode 本地分錄與 flowauto 總帳')
    .requiredOption('--company <code>')
    .option('--json', 'Output JSON')
    .action(async (options) => {
      const ctx = openCompanyContext(options.company);
      try {
        const report = await verifySync({
          platformDb: ctx.platformDb,
          companyDb: ctx.companyDb,
          companyId: ctx.companyId,
        });
        if (options.json) {
          printJson(report);
        } else {
          console.log(`${report.ok ? '✅ 對帳一致' : '⚠️ 對帳有差異'}`);
          console.log(`  本地：${report.local.postedEntries} 筆，借方合計 ${report.local.totalDebitCents} cents`);
          console.log(`  遠端：${report.remote.entries} 筆，借方合計 ${report.remote.totalDebitCents} cents`);
          console.log(`  Outbox：synced=${report.local.outboxSynced} pending=${report.local.outboxPending} failed=${report.local.outboxFailed}`);
          for (const d of report.differences) console.log(`  - ${d}`);
        }
        if (!report.ok) process.exitCode = 1;
      } finally {
        ctx.cleanup();
      }
    });

  sync
    .command('文件')
    .alias('document')
    .description('排隊上傳文件／PDF 到 flowauto 單據庫')
    .requiredOption('--company <code>')
    .requiredOption('--file <path>')
    .requiredOption('--type <documentType>', '例如 invoice / receipt / quote / bill / other')
    .option('--number <documentNo>')
    .option('--party <partyExternalId>')
    .option('--source-id <id>')
    .option('--entry <localJournalEntryId>', '連接到對應分錄（entrySourceId）')
    .option('--json', 'Output JSON')
    .action((options) => {
      const ctx = openCompanyContext(options.company);
      try {
        const row = enqueueDocumentSync(ctx.companyDb, {
          filePath: options.file,
          documentType: options.type,
          documentNo: options.number,
          partyExternalId: options.party,
          sourceId: options.sourceId,
          entrySourceId: options.entry
            ? `claudecode:${options.entry}`
            : null,
        });
        if (options.json) printJson(row);
        else console.log(`📎 已加入上傳隊列：${row.source_id} (${row.status})`);
      } finally {
        ctx.cleanup();
      }
    });

  sync
    .command('網頁鉤')
    .alias('webhook')
    .description('啟動 flowauto webhook 接收器（HMAC 驗簽 + WhatsApp 通知）')
    .requiredOption('--company <code>')
    .option('--port <port>', 'Listen port', '8790')
    .option('--host <host>', 'Listen host', '127.0.0.1')
    .action(async (options) => {
      const ctx = openCompanyContext(options.company);
      const port = Number(options.port) || 8790;
      const server = http.createServer((req, res) => {
        if (req.method === 'GET' && req.url === '/health') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (req.method !== 'POST' || req.url !== '/webhooks/flowauto') {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'not found' }));
          return;
        }
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', async () => {
          try {
            const rawBody = Buffer.concat(chunks).toString('utf8');
            const result = await processFlowautoWebhook({
              platformDb: ctx.platformDb,
              companyDb: ctx.companyDb,
              companyId: ctx.companyId,
              headers: req.headers as Record<string, string | string[] | undefined>,
              rawBody,
            });
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify(result));
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: message }));
          }
        });
      });
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, options.host, () => {
          console.log(`🔗 flowauto webhook listening on http://${options.host}:${port}/webhooks/flowauto`);
          resolve();
        });
      });
      const shutdown = () => {
        server.close(() => {
          ctx.cleanup();
          process.exit(0);
        });
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    });
  sync
    .command('回填')
    .alias('backfill')
    .description('將未入 outbox 的已過帳分錄補回同步隊列')
    .requiredOption('--company <code>')
    .option('--from <YYYY-MM-DD>')
    .option('--to <YYYY-MM-DD>')
    .option('--json', 'Output JSON')
    .action((options) => {
      const ctx = openCompanyContext(options.company);
      try {
        const result = backfillJournalOutbox(ctx.companyDb, {
          from: options.from,
          to: options.to,
        });
        if (options.json) printJson(result);
        else console.log(`✅ 回填掃描 ${result.scanned} 筆，新增 ${result.queued} 筆待同步`);
      } finally {
        ctx.cleanup();
      }
    });

  sync
    .command('用戶')
    .alias('user')
    .description('以電話號碼查詢 flowauto 用戶對應（角色／凍結狀態）')
    .requiredOption('--company <code>')
    .requiredOption('--phone <phone>')
    .option('--json', 'Output JSON')
    .action(async (options) => {
      const ctx = openCompanyContext(options.company);
      try {
        const members = (await fetchFlowautoMembers(
          ctx.platformDb,
          ctx.companyId,
        )) as Array<{
          phone?: string | null;
          email?: string | null;
          name?: string | null;
          role?: string;
          isFrozen?: boolean;
        }>;
        const member = matchMemberByPhone(members, String(options.phone));
        if (options.json) {
          printJson({ found: Boolean(member), member: member ?? null });
        } else if (!member) {
          console.log(`⚠️ 找不到對應電話 ${options.phone} 的 flowauto 用戶`);
        } else {
          console.log(`👤 ${member.name ?? member.email ?? '-'} (${member.role ?? '-'})`);
          console.log(`   phone: ${member.phone ?? '-'}   frozen: ${member.isFrozen ? 'yes' : 'no'}`);
        }
        if (!member || member.isFrozen) process.exitCode = 1;
      } finally {
        ctx.cleanup();
      }
    });

  sync
    .command('批核')
    .alias('approvals')
    .description('同步 flowauto 待批核分錄狀態到本地 outbox')
    .requiredOption('--company <code>')
    .option('--json', 'Output JSON')
    .action(async (options) => {
      const ctx = openCompanyContext(options.company);
      try {
        const summary = await syncApprovalStatuses({
          platformDb: ctx.platformDb,
          companyDb: ctx.companyDb,
          companyId: ctx.companyId,
        });
        if (options.json) printJson(summary);
        else {
          console.log(`📝 批核狀態：pending=${summary.pending} approved=${summary.approved} rejected=${summary.rejected}（本地更新 ${summary.updated} 筆）`);
        }
      } finally {
        ctx.cleanup();
      }
    });

  sync
    .command('訂閱')
    .alias('subscription')
    .description('查詢 flowauto 公司訂閱狀態')
    .requiredOption('--company <code>')
    .option('--json', 'Output JSON')
    .action(async (options) => {
      const ctx = openCompanyContext(options.company);
      try {
        const config = getIntegrationConfig(ctx.platformDb, ctx.companyId);
        if (!config) throw new Error('尚未設定 flowauto 整合');
        const client = createFlowautoClient(config);
        const status = await client.getCompanyStatus();
        if (options.json) printJson(status);
        else {
          const c = status.company as {
            name?: string;
            code?: string;
            subscriptionStatus?: string;
            active?: boolean;
            currentPeriodEnd?: string | null;
          };
          console.log(`🏢 ${c.name ?? '-'} (${c.code ?? '-'})`);
          console.log(`   訂閱狀態：${c.subscriptionStatus ?? '-'}   active=${c.active ? 'yes' : 'no'}`);
          console.log(`   本期到期：${c.currentPeriodEnd ?? '-'}`);
          console.log(`   成員：${status.members?.length ?? 0}`);
        }
      } finally {
        ctx.cleanup();
      }
    });

  sync
    .command('開戶')
    .alias('provision')
    .description('建立本地公司 workspace 並綁定現有 flowauto 公司')
    .requiredOption('--company <code>')
    .requiredOption('--name <name>')
    .requiredOption('--url <baseUrl>')
    .requiredOption('--key-id <keyId>')
    .requiredOption('--secret <secret>')
    .option('--external-code <code>')
    .option('--json', 'Output JSON')
    .action(async (options) => {
      const code = String(options.company).toUpperCase();
      const platformDb = openDatabase(paths.platformDb);
      const platformMigrated = runMigrations(platformDb, 'platform');
      void platformMigrated;
      try {
        const ensured = ensureCompany(paths, platformDb, {
          code,
          name: options.name,
        });
        saveIntegrationConfig(platformDb, {
          companyId: ensured.company.id,
          baseUrl: options.url,
          keyId: options.keyId,
          secret: options.secret,
          externalCompanyCode: options.externalCode ?? code,
        });
        const config = getIntegrationConfig(platformDb, ensured.company.id)!;
        const client = createFlowautoClient(config);
        const remote = await client.getCompany();
        const remoteId =
          typeof remote.company?.id === 'string' ? remote.company.id : undefined;
        if (remoteId) {
          saveIntegrationConfig(platformDb, {
            companyId: ensured.company.id,
            baseUrl: options.url,
            keyId: options.keyId,
            remoteCompanyId: remoteId,
            externalCompanyCode: options.externalCode ?? code,
          });
        }
        const result = {
          created: ensured.created,
          company: { id: ensured.company.id, code: ensured.company.code, name: ensured.company.legal_name },
          remote: remote.company ?? null,
        };
        if (options.json) printJson(result);
        else {
          console.log(`✅ ${ensured.created ? '已建立' : '已連結'}公司 ${ensured.company.code} ⇄ flowauto ${remoteId ?? '-'}`);
        }
      } finally {
        platformDb.close();
      }
    });

}
