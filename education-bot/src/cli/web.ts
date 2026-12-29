import type { Command } from 'commander';
import { paths } from '../config.ts';
import {
  closeInventoryWeb,
  createInventoryWebServer,
} from '../web/inventory-web.ts';

export function registerWeb(program: Command): void {
  program
    .command('web')
    .description('Start the inventory admin web page (入庫單 / 產品 / 庫存)')
    .requiredOption('--company <code>')
    .option('--port <n>', 'Port to listen on', '8787')
    .option('--host <host>', 'Host to bind (keep 127.0.0.1)', '127.0.0.1')
    .action(
      async (options: { company: string; port: string; host: string }) => {
        const port = Number(options.port);
        if (!Number.isInteger(port) || port <= 0 || port > 65535) {
          throw new Error('Invalid --port');
        }
        const server = createInventoryWebServer({
          paths,
          companyCode: options.company,
        });
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(port, options.host, () => resolve());
        });
        console.log(
          `Inventory web (${options.company}): http://${options.host}:${port}/goods-receipts`,
        );
        const shutdown = () => {
          server.close(() => {
            void closeInventoryWeb().finally(() => process.exit(0));
          });
        };
        process.on('SIGINT', shutdown);
        process.on('SIGTERM', shutdown);
      },
    );
}
