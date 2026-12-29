#!/usr/bin/env node
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Command } from 'commander';
import {
  ENV,
  paths,
  TEXT_MODEL,
  VISION_MODEL,
} from '../config.ts';
import { openDatabase } from '../db/connection.ts';
import { runMigrations } from '../db/migrate.ts';
import {
  createCompanyWorkspace,
  initializeProject,
} from '../db/seed.ts';
import {
  getCompanyByCode,
  listCompanies,
  listCompanyChannels,
  renameCompany,
  setCompanyBank,
  setCompanyChannel,
} from '../repositories/platform-repo.ts';
import { assertISODate } from '../lib/dates.ts';
import { companyDbPath } from '../lib/paths.ts';
import {
  companyToJson,
  ensureCompany,
  getCurrentCompany,
  readActiveCompanyCode,
  setCompanyNumber,
  useCompany,
} from '../services/company-management.ts';
import { registerPhase2 } from './phase2.ts';
import { registerPdf } from './pdf.ts';
import { registerDropbox } from './dropbox.ts';
import { registerReceipt } from './receipt.ts';
import { registerPhase7 } from './phase7.ts';
import { registerGroup } from './group.ts';
import { registerUpload } from './upload.ts';
import { registerTenant } from './tenant.ts';
import { registerOcr } from './ocr.ts';
import { registerUser } from './user.ts';
import { registerMonitor } from './monitor.ts';
import { registerRenewal } from './renewal.ts';
import { registerFlowauto } from './flowauto.ts';
import { registerInventory } from './inventory.ts';
import { registerWeb } from './web.ts';
import { registerInstallment } from './installment.ts';
import { registerStatement } from './statement.ts';
import { registerReportPdf } from './report-pdf.ts';
import { registerEducation } from './education.ts';
import { chineseCliPath, translateCliArgs } from './command-names.ts';
import {
  getDropboxAppKey,
  getDropboxRefreshToken,
} from '../dropbox/config.ts';

const program = new Command();
program
  .name('acc')
  .description('政行助手 CLI')
  .version('0.1.0');

function ensurePlatform(): DatabaseSync {
  const db = openDatabase(paths.platformDb);
  runMigrations(db, 'platform');
  return db;
}

program
  .command('doctor')
  .description('Check Node, SQLite, paths, and project state')
  .action(() => {
    const nodeMajor = Number(process.versions.node.split('.')[0] ?? 0);
    const nodeOk = nodeMajor >= 26;
    console.log(`Node:      ${process.versions.node} ${nodeOk ? 'OK' : '(Node >= 26 required)'}`);

    const memory = new DatabaseSync(':memory:');
    const sqlite = memory
      .prepare('SELECT sqlite_version() AS version')
      .get() as { version: string };
    memory.close();
    console.log(`SQLite:    ${sqlite.version}`);
    console.log(`Project:   ${paths.root}`);
    console.log(`Env:       ${ENV}`);
    console.log(`Text model:   ${TEXT_MODEL}`);
    console.log(`Vision model: ${VISION_MODEL}`);
    console.log(
      `Dropbox:   ${
        getDropboxAppKey()
          ? getDropboxRefreshToken()
            ? 'client ID + refresh token configured'
            : 'app key configured'
          : 'not configured (Phase 4 placeholder)'
      }`,
    );

    for (const directory of [
      paths.root,
      paths.platformDir,
      paths.companiesDir,
      paths.dataDir,
      paths.inboxDir,
    ]) {
      fs.mkdirSync(directory, { recursive: true });
      fs.accessSync(directory, fs.constants.W_OK);
    }
    console.log('Directories: writable');

    if (!fs.existsSync(paths.platformDb)) {
      console.log('Platform DB: not initialised. Run: npm run acc -- init');
      process.exitCode = nodeOk ? 0 : 1;
      return;
    }

    const platformDb = openDatabase(paths.platformDb);
    try {
      const companies = listCompanies(platformDb);
      console.log(`Platform DB: ${paths.platformDb}`);
      console.log(`Companies:   ${companies.length}`);
      for (const company of companies) {
        const dbPath = companyDbPath(paths.root, company.code);
        const exists = fs.existsSync(dbPath);
        console.log(
          `  - ${company.code}  ${company.legal_name}  ${company.status}  ${exists ? 'company DB OK' : 'company DB missing'}`,
        );
      }
    } finally {
      platformDb.close();
    }

    process.exitCode = nodeOk ? 0 : 1;
  });

program
  .command('init')
  .description('Initialise platform DB and default company with default chart')
  .action(() => {
    const result = initializeProject(paths);
    console.log('Initialised 政行助手');
    console.log(`Platform DB: ${result.platformDb}`);
    console.log(`Company DB:  ${result.companyDb}`);
    console.log(`Company:     ${result.companyCode}`);
    console.log(`Companies:   ${result.companies}`);
    console.log(`Accounts:    ${result.accounts}`);
    console.log(
      `Migrations:  platform=[${result.migrations.platform.join(', ')}] company=[${result.migrations.company.join(', ')}]`,
    );
  });

program
  .command('migrate')
  .description('Apply pending migrations')
  .option('--all', 'Migrate platform and every company database')
  .action((options: { all?: boolean }) => {
    const platformDb = ensurePlatform();
    try {
      const applied = runMigrations(platformDb, 'platform');
      console.log(
        `Platform migrations: ${applied.length ? applied.join(', ') : 'none pending'}`,
      );

      if (options.all) {
        for (const company of listCompanies(platformDb)) {
          const companyDb = openDatabase(
            companyDbPath(paths.root, company.code),
          );
          try {
            const companyApplied = runMigrations(companyDb, 'company');
            console.log(
              `${company.code}: ${companyApplied.length ? companyApplied.join(', ') : 'none pending'}`,
            );
          } finally {
            companyDb.close();
          }
        }
      }
    } finally {
      platformDb.close();
    }
  });

const company = program.command('company').description('Company management');

type CompanyCreateOptions = {
  code: string;
  name: string;
  fiscalYearStart: string;
  bankName?: string;
  bankAccountName?: string;
  bankAccountNumber?: string;
  fpsId?: string;
};

company
  .command('create')
  .description('Create a company workspace and seed its chart of accounts')
  .requiredOption('--code <code>', 'Company code, e.g. LAC')
  .requiredOption('--name <name>', 'Legal company name')
  .option(
    '--fiscal-year-start <date>',
    'Fiscal year start date (YYYY-MM-DD)',
    `${new Date().getUTCFullYear()}-01-01`,
  )
  .option('--bank-name <name>')
  .option('--bank-account-name <name>')
  .option('--bank-account-number <number>')
  .option('--fps-id <id>')
  .option('--json', 'Output JSON')
  .action(
    (options: CompanyCreateOptions & { json?: boolean }) => {
      const start = assertISODate(options.fiscalYearStart);
      const month = Number(start.slice(5, 7));
      const platformDb = ensurePlatform();
      try {
        const workspace = createCompanyWorkspace(paths, platformDb, {
          code: options.code,
          name: options.name,
          fiscalYearStartMonth: month,
        });
        if (
          options.bankName ||
          options.bankAccountName ||
          options.bankAccountNumber ||
          options.fpsId
        ) {
          setCompanyBank(platformDb, {
            code: workspace.company.code,
            bankName: options.bankName,
            bankAccountName: options.bankAccountName,
            bankAccountNumber: options.bankAccountNumber,
            fpsId: options.fpsId,
          });
        }
        if (options.json) {
          const row =
            getCompanyByCode(platformDb, workspace.company.code) ??
            workspace.company;
          console.log(
            JSON.stringify(
              {
                company: companyToJson(row),
                dbPath: workspace.dbPath,
                accountsTotal: workspace.accountsTotal,
                accountsInserted: workspace.accountsInserted,
              },
              null,
              2,
            ),
          );
          return;
        }
        console.log(`Company: ${workspace.company.code} ${workspace.company.legal_name}`);
        console.log(`DB:      ${workspace.dbPath}`);
        console.log(
          `Accounts: ${workspace.accountsTotal} total, ${workspace.accountsInserted} inserted`,
        );
      } finally {
        platformDb.close();
      }
    },
  );

company
  .command('list')
  .description('List companies')
  .option('--json', 'Output machine-readable JSON')
  .action((options: { json?: boolean }) => {
    const platformDb = ensurePlatform();
    try {
      const companies = listCompanies(platformDb);
      const activeCode = readActiveCompanyCode(paths);
      if (options.json) {
        console.log(
          JSON.stringify({
            activeCode,
            companies: companies.map((row) =>
              companyToJson(row, row.code === activeCode),
            ),
          }),
        );
        return;
      }
      if (!companies.length) {
        console.log('No companies. Run: npm run acc -- init');
        return;
      }
      companies.forEach((row, index) => {
        const marker = row.code === activeCode ? '*' : ' ';
        console.log(
          `${String(index + 1).padStart(2, '0')} ${marker} ${row.company_no ?? '---'} ${row.code}\t${row.legal_name}\t${row.status}\tFY start month ${row.fiscal_year_start_month}`,
        );
      });
    } finally {
      platformDb.close();
    }
  });

company
  .command('show')
  .description('Show one company')
  .requiredOption('--code <code>', 'Company code')
  .option('--json', 'Output machine-readable JSON')
  .action((options: { code: string; json?: boolean }) => {
    const platformDb = ensurePlatform();
    try {
      const row = getCompanyByCode(platformDb, options.code);
      if (!row) {
        throw new Error(`Company not found: ${options.code}`);
      }
      if (options.json) {
        console.log(JSON.stringify({ company: companyToJson(row) }));
        return;
      }
      console.log(
        `${row.code}\t${row.legal_name}\t${row.status}\tFY start month ${row.fiscal_year_start_month}`,
      );
    } finally {
      platformDb.close();
    }
  });

company
  .command('ensure')
  .description('Create a company workspace if missing')
  .requiredOption('--code <code>', 'Company code')
  .option('--name <name>', 'Company name (defaults to the code)')
  .option(
    '--fiscal-year-start <date>',
    'Fiscal year start date (YYYY-MM-DD)',
    `${new Date().getUTCFullYear()}-01-01`,
  )
  .option('--json', 'Output machine-readable JSON')
  .action(
    (options: {
      code: string;
      name?: string;
      fiscalYearStart: string;
      json?: boolean;
    }) => {
      const start = assertISODate(options.fiscalYearStart);
      const month = Number(start.slice(5, 7));
      const platformDb = ensurePlatform();
      try {
        const result = ensureCompany(paths, platformDb, {
          code: options.code,
          name: options.name,
          fiscalYearStartMonth: month,
        });
        if (options.json) {
          console.log(
            JSON.stringify({
              created: result.created,
              company: companyToJson(result.company),
            }),
          );
          return;
        }
        console.log(
          `${result.created ? 'Created' : 'Exists'}: ${result.company.code} ${result.company.legal_name}`,
        );
        console.log(`DB:      ${result.workspace.dbPath}`);
      } finally {
        platformDb.close();
      }
    },
  );

company
  .command('use')
  .description('Set the active company')
  .requiredOption('--code <code>', 'Company code')
  .option('--json', 'Output machine-readable JSON')
  .action((options: { code: string; json?: boolean }) => {
    const platformDb = ensurePlatform();
    try {
      const row = useCompany(paths, platformDb, options.code);
      if (options.json) {
        console.log(JSON.stringify({ company: companyToJson(row, true) }));
        return;
      }
      console.log(`Active company: ${row.code} ${row.legal_name}`);
    } finally {
      platformDb.close();
    }
  });

company
  .command('current')
  .description('Show the active company')
  .option('--json', 'Output machine-readable JSON')
  .action((options: { json?: boolean }) => {
    const platformDb = ensurePlatform();
    try {
      const { activeCode, company: row } = getCurrentCompany(
        paths,
        platformDb,
      );
      if (options.json) {
        console.log(
          JSON.stringify({
            activeCode,
            company: companyToJson(row, true),
          }),
        );
        return;
      }
      console.log(`Active company: ${row.code} ${row.legal_name}`);
    } finally {
      platformDb.close();
    }
  });

company
  .command('rename')
  .description('Rename a company (display and legal name)')
  .requiredOption('--code <code>', 'Company code')
  .requiredOption('--name <name>', 'New company name')
  .option('--json', 'Output machine-readable JSON')
  .action((options: { code: string; name: string; json?: boolean }) => {
    const platformDb = ensurePlatform();
    try {
      const updated = renameCompany(platformDb, {
        code: options.code,
        name: options.name,
      });
      if (options.json) {
        console.log(JSON.stringify({ company: companyToJson(updated) }));
        return;
      }
      console.log(`Renamed ${updated.code}: ${updated.legal_name}`);
    } finally {
      platformDb.close();
    }
  });

const number = company
  .command('number')
  .description('3-digit company number used in document numbers');

number
  .command('set')
  .description('Set the 3-digit company number')
  .requiredOption('--code <code>', 'Company code')
  .requiredOption('--number <NNN>', '3-digit company number')
  .option('--json', 'Output machine-readable JSON')
  .action((options: { code: string; number: string; json?: boolean }) => {
    const platformDb = ensurePlatform();
    try {
      const company = setCompanyNumber(paths, platformDb, {
        code: options.code,
        number: options.number,
      });
      if (options.json) {
        console.log(
          JSON.stringify({ company: companyToJson(company) }),
        );
        return;
      }
      console.log(
        `Company number: ${company.company_no} ${company.code}`,
      );
    } finally {
      platformDb.close();
    }
  });

const bank = company
  .command('bank')
  .description('Bank details printed on invoices and receipts');

bank
  .command('set')
  .description('Set bank details for a company')
  .requiredOption('--code <code>', 'Company code')
  .option('--bank-name <name>')
  .option('--account-name <name>')
  .option('--account-number <number>')
  .option('--fps-id <id>')
  .option('--json', 'Output machine-readable JSON')
  .action(
    (options: {
      code: string;
      bankName?: string;
      accountName?: string;
      accountNumber?: string;
      fpsId?: string;
      json?: boolean;
    }) => {
      const platformDb = ensurePlatform();
      try {
        const updated = setCompanyBank(platformDb, {
          code: options.code,
          bankName: options.bankName,
          bankAccountName: options.accountName,
          bankAccountNumber: options.accountNumber,
          fpsId: options.fpsId,
        });
        if (options.json) {
          console.log(JSON.stringify({ company: companyToJson(updated) }));
          return;
        }
        console.log(
          `Bank details for ${updated.code}: ${updated.bank_name ?? '-'} / ${updated.bank_account_name ?? '-'} / ${updated.bank_account_number ?? '-'} / FPS ${updated.fps_id ?? '-'}`,
        );
      } finally {
        platformDb.close();
      }
    },
  );

bank
  .command('show')
  .description('Show bank details for a company')
  .requiredOption('--code <code>', 'Company code')
  .option('--json', 'Output machine-readable JSON')
  .action((options: { code: string; json?: boolean }) => {
    const platformDb = ensurePlatform();
    try {
      const row = getCompanyByCode(platformDb, options.code);
      if (!row) {
        throw new Error(`Company not found: ${options.code}`);
      }
      if (options.json) {
        console.log(JSON.stringify({ company: companyToJson(row) }));
        return;
      }
      console.log(
        `Bank details for ${row.code}: ${row.bank_name ?? '-'} / ${row.bank_account_name ?? '-'} / ${row.bank_account_number ?? '-'} / FPS ${row.fps_id ?? '-'}`,
      );
    } finally {
      platformDb.close();
    }
  });

const channel = company
  .command('channel')
  .description('Channel account mapping (WhatsApp bridge)');

channel
  .command('set')
  .description('Map a company to a channel account')
  .requiredOption('--company <code>', 'Company code')
  .requiredOption('--channel <channel>', 'e.g. whatsapp')
  .requiredOption('--account <id>', 'WhatsApp bridge account id, e.g. test01')
  .option('--phone <e164>', 'E.164 phone number')
  .option('--json', 'Output JSON')
  .action(
    (options: {
      company: string;
      channel: string;
      account: string;
      phone?: string;
      json?: boolean;
    }) => {
      const platformDb = ensurePlatform();
      try {
        const row = getCompanyByCode(platformDb, options.company);
        if (!row) {
          throw new Error(`Company not found: ${options.company}`);
        }
        const mapping = setCompanyChannel(platformDb, {
          companyId: row.id,
          channel: options.channel,
          accountId: options.account,
          phoneE164: options.phone,
        });
        if (options.json) {
          console.log(JSON.stringify({ mapping }, null, 2));
          return;
        }
        console.log(
          `Mapped ${row.code} -> ${mapping.channel}:${mapping.account_id} ${mapping.phone_e164 ?? ''}`,
        );
      } finally {
        platformDb.close();
      }
    },
  );

channel
  .command('list')
  .description('List channel account mappings for a company')
  .requiredOption('--company <code>', 'Company code')
  .option('--json', 'Output JSON')
  .action((options: { company: string; json?: boolean }) => {
    const platformDb = ensurePlatform();
    try {
      const row = getCompanyByCode(platformDb, options.company);
      if (!row) {
        throw new Error(`Company not found: ${options.company}`);
      }
      const mappings = listCompanyChannels(platformDb, row.id);
      if (options.json) {
        console.log(JSON.stringify({ mappings }, null, 2));
        return;
      }
      if (!mappings.length) {
        console.log('No channel mappings.');
        return;
      }
      for (const mapping of mappings) {
        console.log(
          `${mapping.channel}\t${mapping.account_id}\t${mapping.phone_e164 ?? '-'}\t${mapping.status}`,
        );
      }
    } finally {
      platformDb.close();
    }
  });

type AccountsListOptions = { company: string };

const accounts = program.command('accounts').description('Chart of accounts');

accounts
  .command('list')
  .description('List a company chart of accounts')
  .requiredOption('--company <code>', 'Company code')
  .option('--json', 'Output JSON')
  .action(
    (options: AccountsListOptions & { json?: boolean }) => {
      const dbPath = companyDbPath(paths.root, options.company);
      if (!fs.existsSync(dbPath)) {
        throw new Error(`Company database not found: ${dbPath}`);
      }
      const db = openDatabase(dbPath);
      try {
        const rows = db
          .prepare(
            `SELECT code, name_en, name_zh, type, normal_balance
             FROM accounts ORDER BY code`,
          )
          .all() as Array<{
          code: string;
          name_en: string;
          name_zh: string | null;
          type: string;
          normal_balance: string;
        }>;
        if (options.json) {
          console.log(JSON.stringify({ accounts: rows }, null, 2));
          return;
        }
        for (const row of rows) {
          console.log(
            `${row.code}\t${row.type}\t${row.normal_balance}\t${row.name_en}\t${row.name_zh ?? ''}`,
          );
        }
      } finally {
        db.close();
      }
    },
  );

function listCommands(parent: Command, prefix = ''): void {
  for (const sub of parent.commands) {
    const name = `${prefix}${sub.name()}`;
    console.log(`${chineseCliPath(name)}\t${sub.description() || ''}`);
    listCommands(sub, `${name} `);
  }
}

program
  .command('commands')
  .description('List every CLI command and what it does')
  .action(() => {
    listCommands(program);
  });

registerPhase2(program);
registerPdf(program);
registerDropbox(program);
registerReceipt(program);
registerPhase7(program);
registerGroup(program);
registerUpload(program);
registerTenant(program);
registerOcr(program);
registerUser(program);
registerMonitor(program);
registerRenewal(program);
registerFlowauto(program);
registerInventory(program);
registerWeb(program);
registerInstallment(program);
registerStatement(program);
registerReportPdf(program);
registerEducation(program);

try {
  await program.parseAsync([
    process.argv[0] ?? 'node',
    process.argv[1] ?? 'acc',
    ...translateCliArgs(process.argv.slice(2)),
  ]);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
