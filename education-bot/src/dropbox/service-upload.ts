import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { CompanyRow } from '../repositories/platform-repo.ts';
import { createServiceDropboxClient } from './connection.ts';
import { joinDropboxPath, sanitizeFilename } from './paths.ts';

export type ServiceDocumentType =
  | 'quotation'
  | 'invoice'
  | 'receipt';

const FOLDER: Record<ServiceDocumentType, string> = {
  quotation: 'quotations',
  invoice: 'invoices',
  receipt: 'receipts',
};

export function serviceDocumentPath(
  serviceBaseRoot: string,
  companyCode: string,
  type: ServiceDocumentType,
  number: string,
  filename: string,
): string {
  return joinDropboxPath(
    serviceBaseRoot,
    'companies',
    companyCode,
    FOLDER[type],
    number,
    sanitizeFilename(filename),
  );
}

export async function uploadServiceDocument(input: {
  platformDb: DatabaseSync;
  company: CompanyRow;
  type: ServiceDocumentType;
  number: string;
  filePath: string;
}): Promise<string> {
  const source = path.resolve(input.filePath);
  if (!fs.existsSync(source)) {
    throw new Error(`Document not found: ${source}`);
  }
  const service = createServiceDropboxClient(input.platformDb);
  const remotePath = serviceDocumentPath(
    service.serviceBaseRoot,
    input.company.code,
    input.type,
    input.number,
    path.basename(source),
  );
  const uploaded = await service.client.uploadFile(
    remotePath,
    fs.readFileSync(source),
    { mode: 'overwrite', autorename: false },
  );
  return uploaded.path_display ?? remotePath;
}
