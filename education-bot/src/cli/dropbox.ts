import fs from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import { DROPBOX_SERVICE_COMPANY, paths } from '../config.ts';
import { openDatabase } from '../db/connection.ts';
import { runMigrations } from '../db/migrate.ts';
import { getCompanyByCode } from '../repositories/platform-repo.ts';
import { withCompanyPlatformAsync } from '../services/company-context.ts';
import {
  dropboxTreeMarkdown,
  findDropboxFiles,
  listCompanyDropboxTree,
} from '../services/dropbox-tree.ts';
import {
  createDropboxClientForCompany,
  createServiceDropboxClient,
  deleteDropboxConnection,
  getDropboxConnection,
} from '../dropbox/connection.ts';
import { connectDropbox } from '../dropbox/oauth.ts';
import {
  uploadServiceDocument,
  type ServiceDocumentType,
} from '../dropbox/service-upload.ts';
import {
  getDropboxAppKey,
  getDropboxAppSecret,
  getDropboxRefreshToken,
  getDropboxTestRoot,
} from '../dropbox/config.ts';
import {
  backupCompanyDatabase,
  backupPlatformDatabase,
  listBackups,
  listPlatformBackups,
  restoreBackup,
  syncDocuments,
  testDropboxConnection,
} from '../dropbox/sync.ts';
import {
  joinDropboxPath,
  normalizeDropboxPath,
  resolveCompanyDropboxPath,
} from '../dropbox/paths.ts';

type CompanyOptions = { company: string };
type ConnectOptions = {
  company?: string;
  service?: boolean;
  json?: boolean;
};
type UploadServiceOptions = {
  company: string;
  file: string;
  type: ServiceDocumentType;
  number: string;
  json?: boolean;
};

export function registerDropbox(program: Command): void {
  const dropbox = program
    .command('dropbox')
    .description('Dropbox connection and document sync');

  dropbox
    .command('connect')
    .description('Connect a company or the shared service Dropbox via OAuth')
    .option('--company <code>')
    .option('--service', 'Connect the shared 政行助手/BOT service Dropbox')
    .option('--json', 'Output JSON')
    .action(async (options: ConnectOptions) => {
      const platformDb = openDatabase(paths.platformDb);
      try {
        runMigrations(platformDb, 'platform');
        const code = options.service
          ? DROPBOX_SERVICE_COMPANY
          : options.company;
        if (!code) {
          throw new Error('Provide --company <code> or --service.');
        }
        const company = getCompanyByCode(platformDb, code);
        if (!company) {
          throw new Error(`Company not found: ${code}`);
        }
        const result = await connectDropbox({
          company,
          platformDb,
          paths,
          quiet: options.json === true,
        });
        if (options.json) {
          console.log(
            JSON.stringify(
              {
                company: company.code,
                accountId: result.accountId,
                displayName: result.displayName,
                email: result.email,
                rootPath: result.rootPath,
              },
              null,
              2,
            ),
          );
          return;
        }
        console.log('');
        console.log(`Dropbox connected for ${company.code}`);
        console.log(`  Account: ${result.displayName} <${result.email}>`);
        console.log(`  Account ID: ${result.accountId}`);
        console.log(`  Root: ${result.rootPath}`);
      } finally {
        platformDb.close();
      }
    });

  dropbox
    .command('upload-service')
    .description('Upload a generated document to the shared 政行助手/BOT Dropbox')
    .requiredOption('--company <code>')
    .requiredOption('--file <path>')
    .requiredOption('--type <quotation|invoice|receipt>')
    .requiredOption('--number <document-number>')
    .option('--json', 'Output JSON')
    .action(async (options: UploadServiceOptions) => {
      await withCompanyPlatformAsync(
        paths,
        options.company,
        async ({ company, platformDb }) => {
          const remotePath = await uploadServiceDocument({
            platformDb,
            company,
            type: options.type,
            number: options.number,
            filePath: options.file,
          });
          if (options.json) {
            console.log(JSON.stringify({ path: remotePath }, null, 2));
            return;
          }
          console.log(`Uploaded: ${remotePath}`);
        },
      );
    });

  dropbox
    .command('status')
    .description('Show Dropbox connection status')
    .requiredOption('--company <code>')
    .option('--verify', 'Call Dropbox to verify the connection')
    .option('--json', 'Output JSON')
    .action(
      async (
        options: CompanyOptions & {
          verify?: boolean;
          json?: boolean;
        },
      ) => {
        await withCompanyPlatformAsync(
          paths,
          options.company,
          async ({ company, platformDb }) => {
            const connection = getDropboxConnection(
              platformDb,
              company.id,
            );
            if (options.json) {
              const payload: Record<string, unknown> = {
                company: {
                  code: company.code,
                  name: company.legal_name,
                },
                config: {
                  clientId: Boolean(getDropboxAppKey()),
                  appSecret: Boolean(getDropboxAppSecret()),
                  refreshToken: Boolean(getDropboxRefreshToken()),
                  redirectUri:
                    process.env.DROPBOX_REDIRECT_URI ?? null,
                  secretKey: Boolean(
                    process.env.LOBSTER_SECRET_KEY,
                  ),
                },
                connected: Boolean(connection),
                connection: connection
                  ? {
                      status: connection.status,
                      accountId: connection.dropbox_account_id,
                      rootPath: connection.root_path,
                      connectedAt: connection.connected_at,
                    }
                  : null,
              };
              if (connection && options.verify) {
                const { client } = createDropboxClientForCompany({
                  platformDb,
                  company,
                });
                const account = await client.getCurrentAccount();
                payload.verified = {
                  displayName: account.name.display_name,
                  email: account.email,
                };
              }
              console.log(JSON.stringify(payload, null, 2));
              return;
            }
            console.log(`Company: ${company.code} / ${company.legal_name}`);
            console.log(
              `Client ID / app key: ${getDropboxAppKey() ? 'configured' : 'missing'}`,
            );
            console.log(
              `App secret: ${getDropboxAppSecret() ? 'configured' : 'not used (PKCE/public client)'}`,
            );
            console.log(
              `Refresh token: ${getDropboxRefreshToken() ? 'configured' : 'missing (OAuth will be used)'}`,
            );
            console.log(
              `Redirect URI: ${process.env.DROPBOX_REDIRECT_URI ?? 'missing'}`,
            );
            console.log(
              `Secret key: ${process.env.LOBSTER_SECRET_KEY ? 'configured' : 'missing'}`,
            );
            if (!connection) {
              console.log('Connection: not connected');
              return;
            }
            console.log(`Connection: ${connection.status}`);
            console.log(`Account ID: ${connection.dropbox_account_id}`);
            console.log(`Root: ${connection.root_path}`);
            console.log(`Connected at: ${connection.connected_at}`);
            if (options.verify) {
              const { client } = createDropboxClientForCompany({
                platformDb,
                company,
              });
              const account = await client.getCurrentAccount();
              console.log(
                `Verified: ${account.name.display_name} <${account.email}>`,
              );
            }
          },
        );
      },
    );

  dropbox
    .command('test')
    .description('Upload and delete a small test file in Dropbox')
    .requiredOption('--company <code>')
    .action(async (options: CompanyOptions) => {
      await withCompanyPlatformAsync(
        paths,
        options.company,
        async ({ company, platformDb }) => {
          const { client, connection } =
            createDropboxClientForCompany({ platformDb, company });
          const uploaded = await testDropboxConnection({
            client,
            rootPath: connection.root_path,
          });
          console.log(`Dropbox test OK: ${uploaded.path_display ?? uploaded.name}`);
          console.log(`  rev: ${uploaded.rev}`);
          console.log(`  size: ${uploaded.size} bytes`);
        },
      );
    });

  dropbox
    .command('tree')
    .description('Write a Markdown tree of the company Dropbox folder')
    .requiredOption('--company <code>')
    .option('--path <subpath>', 'Start from a subfolder')
    .option('--out <file>', 'Output Markdown file')
    .option('--json', 'Output JSON')
    .action(
      async (options: {
        company: string;
        path?: string;
        out?: string;
        json?: boolean;
      }) => {
        await withCompanyPlatformAsync(
          paths,
          options.company,
          async ({ db, company, platformDb }) => {
            const tree = await listCompanyDropboxTree({
              platformDb,
              companyDb: db,
              company,
              subPath: options.path,
            });
            const markdown = dropboxTreeMarkdown(tree);
            const stamp = new Date()
              .toISOString()
              .replace(/[:.]/g, '-')
              .slice(0, 19);
            const out =
              options.out ??
              path.join(
                paths.root,
                'companies',
                company.code,
                'exports',
                'dropbox-tree',
                `Dropbox-${company.code}-${stamp}.md`,
              );
            fs.mkdirSync(path.dirname(out), { recursive: true });
            fs.writeFileSync(out, markdown, 'utf8');
            if (options.json) {
              console.log(
                JSON.stringify(
                  {
                    company: tree.company,
                    root: tree.root,
                    folderCount: tree.folderCount,
                    fileCount: tree.fileCount,
                    markdownPath: out,
                  },
                  null,
                  2,
                ),
              );
              return;
            }
            console.log(`Dropbox tree: ${out}`);
            console.log(
              `Folders: ${tree.folderCount} · Files: ${tree.fileCount}`,
            );
          },
        );
      },
    );

  dropbox
    .command('find')
    .description('Find a Dropbox file by name (extension optional)')
    .requiredOption('--company <code>')
    .requiredOption('--query <text>')
    .option('--json', 'Output JSON')
    .action(
      async (options: {
        company: string;
        query: string;
        json?: boolean;
      }) => {
        await withCompanyPlatformAsync(
          paths,
          options.company,
          async ({ db, company, platformDb }) => {
            const tree = await listCompanyDropboxTree({
              platformDb,
              companyDb: db,
              company,
            });
            const matches = findDropboxFiles(tree, options.query);
            if (options.json) {
              console.log(
                JSON.stringify(
                  { query: options.query, matches },
                  null,
                  2,
                ),
              );
              return;
            }
            if (!matches.length) {
              console.log(`No match: ${options.query}`);
              return;
            }
            for (const match of matches) {
              console.log(
                `${match.exact ? '*' : ' '} ${match.displayName}\t${match.path}`,
              );
            }
          },
        );
      },
    );

  dropbox
    .command('download')
    .description('Download a file from the company Dropbox root')
    .requiredOption('--company <code>')
    .requiredOption('--path <dropbox-path>')
    .requiredOption('--out <file>')
    .option('--json', 'Output JSON')
    .action(
      async (options: {
        company: string;
        path: string;
        out: string;
        json?: boolean;
      }) => {
        await withCompanyPlatformAsync(
          paths,
          options.company,
          async ({ company, platformDb }) => {
            const service = createServiceDropboxClient(platformDb);
            const companyRootPath = joinDropboxPath(
              service.serviceBaseRoot,
              'companies',
              company.code,
            );
            const normalized = normalizeDropboxPath(options.path);
            const remotePath = normalized.startsWith('/companies/')
              ? joinDropboxPath(
                  service.serviceBaseRoot,
                  normalized,
                )
              : resolveCompanyDropboxPath(
                  companyRootPath,
                  normalized,
                );
            const root = normalizeDropboxPath(companyRootPath);
            if (
              remotePath !== root &&
              !remotePath.startsWith(`${root}/`)
            ) {
              throw new Error(
                'Path is outside the company Dropbox root.',
              );
            }
            const buffer =
              await service.client.downloadFile(remotePath);
            fs.mkdirSync(path.dirname(options.out), {
              recursive: true,
            });
            fs.writeFileSync(options.out, buffer);
            if (options.json) {
              console.log(
                JSON.stringify(
                  {
                    path: remotePath,
                    out: options.out,
                    bytes: buffer.byteLength,
                  },
                  null,
                  2,
                ),
              );
              return;
            }
            console.log(
              `Downloaded ${remotePath} -> ${options.out} (${buffer.byteLength} bytes)`,
            );
          },
        );
      },
    );

  dropbox
    .command('upload')
    .description('Upload a local file under the company Dropbox root')
    .requiredOption('--company <code>')
    .requiredOption('--file <path>')
    .requiredOption('--path <relative-dropbox-path>')
    .option('--overwrite', 'Overwrite an existing file')
    .option('--json', 'Output JSON')
    .action(
      async (
        options: CompanyOptions & {
          file: string;
          path: string;
          overwrite?: boolean;
          json?: boolean;
        },
      ) => {
        const localPath = path.resolve(options.file);
        if (!fs.existsSync(localPath)) {
          throw new Error(`Local file not found: ${localPath}`);
        }
        await withCompanyPlatformAsync(
          paths,
          options.company,
          async ({ company, platformDb }) => {
            const { client, connection } =
              createDropboxClientForCompany({ platformDb, company });
            const remotePath = resolveCompanyDropboxPath(
              connection.root_path,
              options.path,
            );
            const bytes = fs.readFileSync(localPath);
            const uploaded = await client.uploadFile(remotePath, bytes, {
              mode: options.overwrite ? 'overwrite' : 'add',
              autorename: false,
            });
            if (options.json) {
              console.log(
                JSON.stringify(
                  {
                    localPath,
                    path: uploaded.path_display ?? remotePath,
                    rev: uploaded.rev ?? null,
                    sizeBytes: uploaded.size ?? bytes.byteLength,
                  },
                  null,
                  2,
                ),
              );
              return;
            }
            console.log(`Uploaded: ${uploaded.path_display ?? remotePath}`);
            console.log(`  rev: ${uploaded.rev}`);
            console.log(`  size: ${uploaded.size} bytes`);
          },
        );
      },
    );

  dropbox
    .command('list')
    .description('List a Dropbox folder under the company root')
    .requiredOption('--company <code>')
    .option('--path <relative-dropbox-path>', 'default: company root')
    .action(
      async (options: CompanyOptions & { path?: string }) => {
        await withCompanyPlatformAsync(
          paths,
          options.company,
          async ({ company, platformDb }) => {
            const { client, connection } =
              createDropboxClientForCompany({ platformDb, company });
            const remotePath = options.path
              ? resolveCompanyDropboxPath(
                  connection.root_path,
                  options.path,
                )
              : connection.root_path;
            const entries = await client.listFolder(remotePath);
            for (const entry of entries) {
              console.log(
                `${entry['.tag']}\t${entry.path_display ?? entry.name}\t${entry.size ?? ''}`,
              );
            }
          },
        );
      },
    );

  dropbox
    .command('move')
    .description('Move a file/folder inside the company Dropbox root')
    .requiredOption('--company <code>')
    .requiredOption('--from <relative-path>')
    .requiredOption('--to <relative-path>')
    .option('--json', 'Output JSON')
    .action(
      async (
        options: CompanyOptions & {
          from: string;
          to: string;
          json?: boolean;
        },
      ) => {
        await withCompanyPlatformAsync(
          paths,
          options.company,
          async ({ company, platformDb }) => {
            const { client, connection } =
              createDropboxClientForCompany({ platformDb, company });
            const from = resolveCompanyDropboxPath(
              connection.root_path,
              options.from,
            );
            const to = resolveCompanyDropboxPath(
              connection.root_path,
              options.to,
            );
            const moved = await client.move(from, to);
            if (options.json) {
              console.log(
                JSON.stringify(
                  {
                    from,
                    to: moved.path_display ?? to,
                  },
                  null,
                  2,
                ),
              );
              return;
            }
            console.log(`Moved: ${moved.path_display ?? to}`);
          },
        );
      },
    );

  dropbox
    .command('sync')
    .description('Upload generated PDF documents to Dropbox')
    .requiredOption('--company <code>')
    .option('--json', 'Output JSON')
    .action(
      async (options: CompanyOptions & { json?: boolean }) => {
        await withCompanyPlatformAsync(
          paths,
          options.company,
          async ({ company, db, platformDb }) => {
            const { client, connection } =
              createDropboxClientForCompany({ platformDb, company });
            const result = await syncDocuments({
              db,
              projectRoot: paths.root,
              company,
              client,
              rootPath: connection.root_path,
            });
            if (options.json) {
              console.log(JSON.stringify(result, null, 2));
              if (result.errors.length) {
                process.exitCode = 1;
              }
              return;
            }
            console.log(`Uploaded: ${result.uploaded}`);
            console.log(`Skipped:  ${result.skipped}`);
          if (result.errors.length) {
            for (const error of result.errors) {
              console.log(
                `Error ${error.documentId}: ${error.error}`,
              );
            }
            process.exitCode = 1;
          }
        },
      );
    });

  dropbox
    .command('backup')
    .description('Upload an encrypted SQLite backup to Dropbox')
    .requiredOption('--company <code>')
    .option('--service', 'Use the shared THE Y/BOT service Dropbox')
    .option('--json', 'Output JSON')
    .action(
      async (
        options: CompanyOptions & {
          service?: boolean;
          json?: boolean;
        },
      ) => {
      const secretKey = process.env.LOBSTER_SECRET_KEY?.trim();
      if (!secretKey) {
        throw new Error(
          'LOBSTER_SECRET_KEY is missing. Run: acc dropbox connect --company <code>',
        );
      }
      const testRoot = process.env.DROPBOX_TEST_ROOT?.trim() || '/';
      await withCompanyPlatformAsync(
        paths,
        options.company,
        async ({ company, db, platformDb }) => {
          const service = options.service
            ? createServiceDropboxClient(platformDb)
            : null;
          const { client } = service
            ? service
            : createDropboxClientForCompany({
                platformDb,
                company,
              });
          const backup = await backupCompanyDatabase({
            db,
            company,
            client,
            testRoot: service
              ? service.serviceBaseRoot
              : testRoot,
            secretKey,
            localBackupDir: path.join(
              paths.root,
              'companies',
              company.code,
              'backups',
            ),
          });
          if (options.json) {
            console.log(JSON.stringify(backup, null, 2));
            return;
          }
          console.log(`Backup uploaded: ${backup.remotePath}`);
          if (backup.localPath) {
            console.log(`Local copy:     ${backup.localPath}`);
          }
          console.log(`  size: ${backup.sizeBytes} bytes`);
          console.log(`  sha256: ${backup.sha256}`);
        },
      );
    });

  dropbox
    .command('backups')
    .description('List encrypted backups stored in Dropbox')
    .requiredOption('--company <code>')
    .option('--service', 'Use the shared THE Y/BOT service Dropbox')
    .option('--json', 'Output JSON')
    .action(
      async (
        options: CompanyOptions & {
          service?: boolean;
          json?: boolean;
        },
      ) => {
      const testRoot = getDropboxTestRoot();
      await withCompanyPlatformAsync(
        paths,
        options.company,
        async ({ company, platformDb }) => {
          const service = options.service
            ? createServiceDropboxClient(platformDb)
            : null;
          const { client } = service
            ? service
            : createDropboxClientForCompany({
                platformDb,
                company,
              });
          const entries = await listBackups({
            client,
            testRoot: service
              ? service.serviceBaseRoot
              : testRoot,
            companyCode: company.code,
          });
          if (options.json) {
            console.log(
              JSON.stringify({ backups: entries }, null, 2),
            );
            return;
          }
          if (!entries.length) {
            console.log('No backups found.');
            return;
          }
          for (const entry of entries) {
            console.log(
              `${entry.path_display ?? entry.name}\t${entry.size ?? ''}`,
            );
          }
        },
      );
    });

  dropbox
    .command('restore')
    .description('Download, decrypt, and verify an encrypted backup')
    .requiredOption('--company <code>')
    .requiredOption('--path <dropbox-backup-path>')
    .requiredOption('--out <local-db-path>')
    .option('--service', 'Use the shared THE Y/BOT service Dropbox')
    .option('--json', 'Output JSON')
    .action(
      async (
        options: CompanyOptions & {
          path: string;
          out: string;
          service?: boolean;
          json?: boolean;
        },
      ) => {
        const secretKey = process.env.LOBSTER_SECRET_KEY?.trim();
        if (!secretKey) {
          throw new Error('LOBSTER_SECRET_KEY is missing.');
        }
        const testRoot = getDropboxTestRoot();
        const remotePath = normalizeDropboxPath(options.path);
        if (!options.service) {
          const backupRoot = joinDropboxPath(
            testRoot,
            'backups',
            options.company,
          );
          if (
            remotePath !== backupRoot &&
            !remotePath.startsWith(`${backupRoot}/`)
          ) {
            throw new Error(
              `Backup path must be under ${backupRoot}/ for this company.`,
            );
          }
        }

        await withCompanyPlatformAsync(
          paths,
          options.company,
          async ({ company, platformDb }) => {
            const service = options.service
              ? createServiceDropboxClient(platformDb)
              : null;
            const { client } = service
              ? service
              : createDropboxClientForCompany({
                  platformDb,
                  company,
                });
            const restored = await restoreBackup({
              client,
              remotePath,
              outputPath: path.resolve(options.out),
              secretKey,
            });
            if (options.json) {
              console.log(JSON.stringify(restored, null, 2));
              return;
            }
            console.log(`Restored: ${restored.outputPath}`);
            console.log(`  size: ${restored.sizeBytes} bytes`);
            console.log(`  sha256: ${restored.sha256}`);
            console.log('  integrity_check: ok');
          },
        );
      },
    );

  dropbox
    .command('backup-platform')
    .description('Upload an encrypted platform DB backup to service Dropbox')
    .option('--json', 'Output JSON')
    .action(async (options: { json?: boolean }) => {
      const secretKey = process.env.LOBSTER_SECRET_KEY?.trim();
      if (!secretKey) {
        throw new Error('LOBSTER_SECRET_KEY is missing.');
      }
      await withCompanyPlatformAsync(
        paths,
        DROPBOX_SERVICE_COMPANY,
        async ({ platformDb }) => {
          const service = createServiceDropboxClient(platformDb);
          const backup = await backupPlatformDatabase({
            db: platformDb,
            client: service.client,
            serviceBaseRoot: service.serviceBaseRoot,
            secretKey,
            localBackupDir: path.join(
              paths.root,
              'platform',
              'backups',
            ),
          });
          if (options.json) {
            console.log(JSON.stringify(backup, null, 2));
            return;
          }
          console.log(`Platform backup: ${backup.remotePath}`);
          if (backup.localPath) {
            console.log(`Local copy:     ${backup.localPath}`);
          }
          console.log(`  size: ${backup.sizeBytes} bytes`);
          console.log(`  sha256: ${backup.sha256}`);
        },
      );
    });

  dropbox
    .command('platform-backups')
    .description('List encrypted platform DB backups')
    .option('--json', 'Output JSON')
    .action(async (options: { json?: boolean }) => {
      await withCompanyPlatformAsync(
        paths,
        DROPBOX_SERVICE_COMPANY,
        async ({ platformDb }) => {
          const service = createServiceDropboxClient(platformDb);
          const entries = await listPlatformBackups({
            client: service.client,
            serviceBaseRoot: service.serviceBaseRoot,
          });
          if (options.json) {
            console.log(
              JSON.stringify({ backups: entries }, null, 2),
            );
            return;
          }
          if (!entries.length) {
            console.log('No platform backups found.');
            return;
          }
          for (const entry of entries) {
            console.log(
              `${entry.path_display ?? entry.name}\t${entry.size ?? ''}`,
            );
          }
        },
      );
    });

  dropbox
    .command('restore-platform')
    .description('Download, decrypt, and verify a platform DB backup')
    .requiredOption('--path <dropbox-backup-path>')
    .requiredOption('--out <local-db-path>')
    .option('--json', 'Output JSON')
    .action(
      async (options: {
        path: string;
        out: string;
        json?: boolean;
      }) => {
        const secretKey = process.env.LOBSTER_SECRET_KEY?.trim();
        if (!secretKey) {
          throw new Error('LOBSTER_SECRET_KEY is missing.');
        }
        await withCompanyPlatformAsync(
          paths,
          DROPBOX_SERVICE_COMPANY,
          async ({ platformDb }) => {
            const service = createServiceDropboxClient(platformDb);
            const restored = await restoreBackup({
              client: service.client,
              remotePath: normalizeDropboxPath(options.path),
              outputPath: path.resolve(options.out),
              secretKey,
            });
            if (options.json) {
              console.log(JSON.stringify(restored, null, 2));
              return;
            }
            console.log(`Restored: ${restored.outputPath}`);
            console.log(`  size: ${restored.sizeBytes} bytes`);
            console.log(`  sha256: ${restored.sha256}`);
            console.log('  integrity_check: ok');
          },
        );
      },
    );

  dropbox
    .command('disconnect')
    .description('Remove the stored Dropbox connection')
    .requiredOption('--company <code>')
    .option('--json', 'Output JSON')
    .action(
      async (options: CompanyOptions & { json?: boolean }) => {
        await withCompanyPlatformAsync(
          paths,
          options.company,
          async ({ company, platformDb }) => {
            deleteDropboxConnection(platformDb, company.id);
            if (options.json) {
              console.log(
                JSON.stringify(
                  {
                    company: company.code,
                    disconnected: true,
                  },
                  null,
                  2,
                ),
              );
              return;
            }
            console.log(`Dropbox disconnected for ${company.code}`);
          },
        );
      },
    );
}
