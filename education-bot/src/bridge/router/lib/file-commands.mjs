import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createExportZip,
  findExportFiles,
  listExportEntries,
  resolveDirectoryFile,
  resolveExportReference,
} from '../../../services/document-files.ts';
import { hkNowParts } from './recurring.mjs';

export function createFileCommands(deps) {
  const {
    runAcc,
    runAccText,
    sendWhatsAppMedia,
    chatTarget,
    currentGroupId,
    currentCompanyCode,
    log,
    errorMessage,
    money,
    DEFAULT_ACCOUNT_ID,
    PROJECT_ROOT,
  } = deps;

const FILE_LISTING_TTL_MS = 15 * 60 * 1000;
const fileListings = new Map();

function fileListingKey(ctx, event) {
  return `${ctx?.accountId ?? DEFAULT_ACCOUNT_ID}:${
    ctx?.conversationId ?? event?.chatId ?? ''
  }`;
}

function saveFileListing(ctx, event, listing) {
  const key = fileListingKey(ctx, event);
  fileListings.set(key, {
    ...listing,
    expiresAt: Date.now() + FILE_LISTING_TTL_MS,
  });
  if (fileListings.size > 200) {
    const oldest = fileListings.keys().next().value;
    if (oldest) fileListings.delete(oldest);
  }
}

function loadFileListing(ctx, event) {
  const key = fileListingKey(ctx, event);
  const listing = fileListings.get(key);
  if (!listing) return null;
  if (listing.expiresAt <= Date.now()) {
    fileListings.delete(key);
    return null;
  }
  return listing;
}

function formatFileSize(bytes) {
  const value = Number(bytes ?? 0);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

async function handleFiledCommand(
  args,
  ctx,
  event,
  company,
  options = {},
) {
  const tokens = args.map((value) => String(value));
  const all = tokens[0]?.toLowerCase() === 'all';
  if (all && !options.companyAdmin && !options.platformAdmin) {
    return {
      text: '⛔ 只有 company_admin / platform_admin 可以睇全公司 filing 記錄。',
    };
  }
  let cursor = all ? 1 : 0;
  let batchId = '';
  let month = '';
  const arg = String(tokens[cursor] ?? '').trim();
  if (arg) {
    if (/^ub_[A-Za-z0-9-]+$/.test(arg)) {
      batchId = arg;
    } else if (/^\d{4}-\d{2}$/.test(arg)) {
      month = arg;
    } else {
      return {
        text: '用法：/已歸檔 記錄 [YYYY-MM | <批次號> | 全部]',
      };
    }
    cursor += 1;
  }
  if (tokens[cursor]) {
    return { text: '用法：/已歸檔 記錄 [YYYY-MM | <批次號> | 全部]' };
  }

  const groupId = all ? '' : currentGroupId(ctx, event);
  if (!groupId && !all && !batchId) {
    return {
      text: '請喺已綁定嘅 WhatsApp group 用 /已歸檔 記錄；高層要睇全公司就用 /已歸檔 記錄 全部。',
    };
  }
  if (!groupId && batchId && !options.companyAdmin && !options.platformAdmin) {
    return {
      text: '請喺已綁定嘅 WhatsApp group 用 /已歸檔 記錄 <批次號>。',
    };
  }

  const accArgs = [
    'upload',
    'history',
    '--company',
    company,
    '--status',
    'filed,partially_filed',
    '--limit',
    '10',
    '--json',
  ];
  if (groupId) accArgs.push('--group-jid', groupId);
  if (month) accArgs.push('--month', month);
  if (batchId) accArgs.push('--batch-id', batchId);

  const result = await runAcc(accArgs);
  const batches = Array.isArray(result.batches) ? result.batches : [];
  if (!batches.length) {
    return {
      text: batchId
        ? `搵唔到 filed batch：${batchId}`
        : '未有 filed upload batch。',
    };
  }

  const money = (cents) =>
    typeof cents === 'number'
      ? `HK$${(cents / 100).toLocaleString('en-HK', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`
      : '-';
  const when = (value) => {
    if (!value) return '-';
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) {
      return String(value).replace('T', ' ').slice(0, 16);
    }
    const hk = hkNowParts(ms);
    return `${hk.date} ${hk.hm}`;
  };

  if (batchId) {
    const batch = batches[0];
    const lines = [
      `📁 Batch ${batch.batchNo ?? batch.id}`,
      `Status: ${batch.status} · Filed: ${when(batch.filedAt)} · Items: ${batch.itemCount}`,
    ];
    if (batch.folders?.length) {
      lines.push('Folders:');
      for (const folder of batch.folders) {
        lines.push(`- ${folder}`);
      }
    }
    for (const item of batch.items ?? []) {
      const ref = item.reference ? ` · ${item.reference}` : '';
      lines.push(
        `#${item.sequenceNo} ${item.status} · ${item.fileType ?? 'other'} · ${money(
          item.amountCents,
        )}${ref}`,
      );
      if (item.dropboxPath) lines.push(`  ${item.dropboxPath}`);
    }
    return { text: lines.join('\n') };
  }

  const label = all ? '全公司' : `group ${groupId}`;
  const lines = [`📁 Filed batches — ${label}`];
  batches.forEach((batch, index) => {
    if (index > 0) lines.push('');
    lines.push(
      `Date: ${when(batch.filedAt ?? batch.createdAt)}`,
      `batch-id: ${batch.batchNo ?? batch.id}`,
      `Status: [${batch.status}]`,
      `number(s) of items: ${batch.itemCount}`,
    );
  });
  lines.push('', '/已歸檔 記錄 <批次號> 睇項目');
  return { text: lines.join('\n') };
}

function exportsRootFor(company) {
  return path.join(PROJECT_ROOT, 'companies', company, 'exports');
}

function fileAliasLabel(entry) {
  return `${entry.name}${entry.isDirectory ? '/' : ''}`;
}

async function sendFileToChat(
  file,
  ctx,
  event,
  company = '',
) {
  const target = chatTarget(ctx, event);
  if (!target) return { text: '⚠️ 搵唔到發送目標。' };
  try {
    await sendWhatsAppMedia({
      target,
      mediaPath: file.absolutePath,
      caption: company
        ? `🏢 ${company}｜檔案 ${file.name}`
        : `檔案 ${file.name}`,
      accountId: ctx?.accountId ?? DEFAULT_ACCOUNT_ID,
    });
    log(`file sent target=${target} file=${file.name}`);
    return {};
  } catch (error) {
    return {
      text: `檔案發送失敗：${errorMessage(error)}`,
    };
  }
}

async function renderExportListing(
  company,
  folder,
  filter,
  page,
  ctx,
  event,
) {
  const root = exportsRootFor(company);
  if (!fs.existsSync(root)) {
    return { text: '未找到 exports folder。' };
  }
  let result;
  try {
    result = listExportEntries({
      exportsRoot: root,
      folder,
      filter,
      page,
      pageSize: 10,
    });
  } catch (error) {
    return { text: `檔案列表失敗：${errorMessage(error)}` };
  }
  if (!result.total) {
    return {
      text:
        folder || filter
          ? `搵唔到符合「${filter || folder}」嘅檔案。`
          : '未有檔案。',
    };
  }
  const aliases = {};
  const lines = [
    `📁 ${company}/exports${folder ? `/${folder}` : ''}${
      filter ? ` · ${filter}` : ''
    }`,
    `Page ${result.page}/${result.pages} · ${result.total} entries`,
  ];
  result.entries.forEach((entry, index) => {
    const alias = `A${index + 1}`;
    aliases[alias] = {
      path: entry.absolutePath,
      isDirectory: entry.isDirectory,
      label: fileAliasLabel(entry),
    };
    const detail = entry.isDirectory
      ? `${entry.fileCount} files`
      : formatFileSize(entry.sizeBytes);
    lines.push(`${alias}  ${fileAliasLabel(entry)}  ${detail}`);
  });
  lines.push(
    '',
    '/攞檔 A1 傳送檔案',
    '/已歸檔 下一頁',
    '/已歸檔 上一頁',
  );
  saveFileListing(ctx, event, {
    kind: 'files',
    folder,
    filter,
    page: result.page,
    pages: result.pages,
    aliases,
  });
  return { text: lines.join('\n') };
}

async function handleBatchGet(batchId, ctx, event, company) {
  const result = await runAcc([
    'upload',
    'batch',
    '--company',
    company,
    '--batch-id',
    batchId,
    '--json',
  ]);
  const items = (Array.isArray(result.items) ? result.items : []).filter(
    (item) => item.local_path || item.dropbox_path,
  );
  if (!items.length) {
    return { text: `Batch ${batchId} 冇可發送檔案。` };
  }
  if (items.length === 1) {
    const item = items[0];
    if (!item.local_path) {
      return {
        text: `#${item.sequence_no} 只喺 Dropbox：${item.dropbox_path}\n（Dropbox download 未支援）`,
      };
    }
    return sendFileToChat({
        absolutePath: item.local_path,
        name: path.basename(item.local_path),
      }, ctx, event, company);
  }
  const aliases = {};
  const lines = [`Batch ${batchId}：`];
  items.slice(0, 10).forEach((item, index) => {
    const alias = `B${index + 1}`;
    aliases[alias] = {
      path: item.local_path ?? '',
      isDirectory: false,
      label: `#${item.sequence_no} ${item.file_type ?? 'other'}${
        item.local_path ? '' : ' (Dropbox only)'
      }`,
      dropboxPath: item.dropbox_path ?? '',
    };
    lines.push(
      `${alias}  #${item.sequence_no} ${item.file_type ?? 'other'} ${
        item.local_path ? '' : '(Dropbox only)'
      }`,
    );
  });
  saveFileListing(ctx, event, { kind: 'batch', aliases });
  lines.push('', '/攞檔 B1 發送');
  return { text: lines.join('\n') };
}

async function handleGetCommand(
  body,
  ctx,
  event,
  companyOverride = null,
) {
  const company = companyOverride || (await currentCompanyCode());
  const reference = String(body ?? '')
    .replace(/^\s*\/?get\b/i, '')
    .trim();
  const listing = loadFileListing(ctx, event);

  if (!reference) {
    if (listing?.aliases && Object.keys(listing.aliases).length) {
      const lines = ['可用 alias：'];
      for (const [alias, item] of Object.entries(
        listing.aliases,
      ).slice(0, 10)) {
        lines.push(`${alias}  ${item.label}`);
      }
      lines.push('', '用法：/攞檔 <代號|檔名|文件號碼|最近發票>');
      return { text: lines.join('\n') };
    }
    return {
      text: '用法：/攞檔 <代號|檔名|文件號碼|最近發票|批次號>',
    };
  }

  const alias = reference.toUpperCase();
  if (/^[A-Z]\d+$/.test(alias) && listing?.aliases?.[alias]) {
    const item = listing.aliases[alias];
    if (!item.path) {
      return {
        text: `${alias} 只喺 Dropbox：${item.dropboxPath ?? '-'}\n（Dropbox download 未支援）`,
      };
    }
    let file = null;
    if (item.isDirectory) {
      file = resolveDirectoryFile(item.path);
    } else if (fs.existsSync(item.path)) {
      const stat = fs.statSync(item.path);
      file = {
        absolutePath: item.path,
        name: path.basename(item.path),
        sizeBytes: stat.size,
      };
    }
    if (!file) {
      return {
        text: `代號 ${alias} 嘅檔案已不存在，請重新 /已歸檔。`,
      };
    }
    return sendFileToChat(file, ctx, event, company);
  }

  if (/^ub_[A-Za-z0-9-]+$/.test(reference)) {
    return handleBatchGet(reference, ctx, event, company);
  }

  const root = exportsRootFor(company);
  if (!fs.existsSync(root)) {
    return { text: '未找到 exports folder。' };
  }
  let matches = [];
  try {
    matches = resolveExportReference({
      exportsRoot: root,
      reference,
    });
  } catch (error) {
    return { text: `搵檔案失敗：${errorMessage(error)}` };
  }
  if (!matches.length) {
    return {
      text: `搵唔到檔案：${reference}\n用 /已歸檔 或 /搵 搵。`,
    };
  }
  if (matches.length === 1) {
    return sendFileToChat(matches[0], ctx, event, company);
  }
  const aliases = {};
  const lines = [`搵到 ${matches.length} 個相符檔案：`];
  matches.slice(0, 10).forEach((file, index) => {
    const value = `G${index + 1}`;
    aliases[value] = {
      path: file.absolutePath,
      isDirectory: false,
      label: file.relativePath,
    };
    lines.push(
      `${value}  ${file.relativePath}  ${formatFileSize(file.sizeBytes)}`,
    );
  });
  saveFileListing(ctx, event, { kind: 'get', aliases });
  lines.push('', '/攞檔 G1 發送');
  return { text: lines.join('\n') };
}

async function handleFindCommand(
  body,
  ctx,
  event,
  companyOverride = null,
) {
  const company = companyOverride || (await currentCompanyCode());
  const query = String(body ?? '')
    .replace(/^\s*\/?find\b/i, '')
    .trim();
  if (!query) {
    return { text: '用法：/搵 <檔名|文件號碼|關鍵字>' };
  }
  const root = exportsRootFor(company);
  if (!fs.existsSync(root)) {
    return { text: '未找到 exports folder。' };
  }
  let files = [];
  try {
    files = findExportFiles({
      exportsRoot: root,
      query,
      limit: 10,
    });
  } catch (error) {
    return { text: `搜尋失敗：${errorMessage(error)}` };
  }
  if (!files.length) {
    return {
      text: `搵唔到「${query}」。\n試下 /已歸檔 <資料夾> 或用文件號碼。`,
    };
  }
  const aliases = {};
  const lines = [`🔎 ${query} — ${files.length} results`];
  files.forEach((file, index) => {
    const alias = `R${index + 1}`;
    aliases[alias] = {
      path: file.absolutePath,
      isDirectory: false,
      label: file.relativePath,
    };
    lines.push(
      `${alias}  ${file.relativePath}  ${formatFileSize(file.sizeBytes)}`,
    );
  });
  saveFileListing(ctx, event, { kind: 'find', aliases });
  lines.push('', '/攞檔 R1 發送');
  return { text: lines.join('\n') };
}

async function handleZipCommand(
  body,
  ctx,
  event,
  companyOverride = null,
) {
  const company = companyOverride || (await currentCompanyCode());
  const tokens = String(body ?? '')
    .replace(/^\s*\/?zip\b/i, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const folder = tokens[0] ?? '';
  const filter = tokens.slice(1).join(' ');
  if (!/^[A-Za-z0-9_-]+$/.test(folder)) {
    return { text: '用法：/打包 <資料夾> [篩選]' };
  }
  try {
    const zip = await createExportZip({
      exportsRoot: exportsRootFor(company),
      folder,
      filter,
    });
    try {
      return await sendFileToChat({
          absolutePath: zip.zipPath,
          name: path.basename(zip.zipPath),
        }, ctx, event, company);
    } finally {
      zip.cleanup();
    }
  } catch (error) {
    return { text: `ZIP 失敗：${errorMessage(error)}` };
  }
}

async function handleFilesCommand(
  body,
  ctx,
  event,
  companyOverride = null,
  options = {},
) {
  const company = companyOverride || (await currentCompanyCode());
  const header = String(body ?? '')
    .replace(/^\s*\/?files\b/i, '')
    .trim();
  const headerTokens = header.split(/\s+/).filter(Boolean);
  const action = headerTokens[0]?.toLowerCase() ?? '';

  if (action === 'filed') {
    return handleFiledCommand(
      headerTokens.slice(1),
      ctx,
      event,
      company,
      options,
    );
  }

  if (action === 'next' || action === 'prev') {
    const listing = loadFileListing(ctx, event);
    if (!listing || listing.kind !== 'files') {
      return {
        text: '未有一份檔案列表；先打 /已歸檔 或 /已歸檔 <資料夾>。',
      };
    }
    const page =
      listing.page + (action === 'next' ? 1 : -1);
    return renderExportListing(
      company,
      listing.folder,
      listing.filter,
      page,
      ctx,
      event,
    );
  }

  const folder = headerTokens[0] ?? '';
  const filter = headerTokens.slice(1).join(' ');
  if (folder && !/^[A-Za-z0-9_-]+$/.test(folder)) {
    return {
      text: '用法：/已歸檔 | /已歸檔 <資料夾> [篩選] | /已歸檔 下一頁 | /已歸檔 上一頁',
    };
  }
  return renderExportListing(
    company,
    folder,
    filter,
    1,
    ctx,
    event,
  );
}

async function handleBankFileCommand(body, ctx, event, companyOverride = null) {
  const company = companyOverride || (await currentCompanyCode());
  const parts = String(body ?? '')
    .replace(/^\s*\/?bankfile\b/i, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const month = parts[0] ?? '';
  const account = parts[1] ?? '';
  if (!/^\d{4}-\d{2}$/.test(month)) {
    return { text: '用法：/對數 匯出 YYYY-MM [戶口]' };
  }
  const target = chatTarget(ctx, event);
  if (!target) {
    return { text: '⚠️ 搵唔到發送目標。' };
  }
  try {
    const args = [
      'bank',
      'export',
      '--company',
      company,
      '--month',
      month,
    ];
    if (account) args.push('--account', account);
    const stdout = await runAccText(args);
    const match = stdout.match(/Bank CSV:\s*(.+)/);
    const csvPath = match ? match[1].trim() : '';
    if (!csvPath) throw new Error('找唔到 CSV 路徑。');
    await sendWhatsAppMedia({
      target,
      mediaPath: csvPath,
      caption: `銀行對數 CSV ${month}`,
      accountId: ctx?.accountId ?? DEFAULT_ACCOUNT_ID,
    });
    log(
      `bankfile month=${month} account=${account || '-'} target=${target}`,
    );
    return {};
  } catch (error) {
    return {
      text: `銀行對數 CSV 失敗：${errorMessage(error)}`,
    };
  }
}

async function handleSendMeCommand(
  body,
  ctx,
  event,
  companyOverride = null,
) {
  const query = String(body ?? '')
    .replace(/^\s*\/?sendme\b/i, '')
    .trim();
  if (!query) {
    return {
      text: '用法：/傳送 <檔名，唔使副檔名>\n例：/傳送 AAA',
    };
  }
  const company = companyOverride || (await currentCompanyCode());
  if (!company) return { text: '搵唔到目前公司。' };
  const target = chatTarget(ctx, event);
  if (!target) return { text: '搵唔到發送目標。' };
  const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;

  let found;
  try {
    found = await runAcc([
      'dropbox',
      'find',
      '--company',
      company,
      '--query',
      query,
      '--json',
    ]);
  } catch (error) {
    return { text: `搵檔案失敗：${errorMessage(error)}` };
  }
  const matches = Array.isArray(found?.matches) ? found.matches : [];
  if (!matches.length) {
    return { text: `搵唔到檔案：${query}` };
  }
  const exact = matches.filter((match) => match.exact);
  const chosen =
    exact.length === 1
      ? exact[0]
      : matches.length === 1
        ? matches[0]
        : null;
  if (!chosen) {
    return {
      text: [
        `搵到 ${matches.length} 個匹配：`,
        ...matches
          .slice(0, 10)
          .map((match) => `- ${match.displayName ?? match.name}`),
        '請輸入更完整嘅檔名。',
      ].join('\n'),
    };
  }

  const displayName = chosen.displayName || chosen.name;
  const hasExtension = /\.[^./\\]+$/.test(displayName);
  const sendName = hasExtension
    ? displayName
    : `${displayName}${path.extname(chosen.name)}`;
  const safeName =
    path.basename(sendName).replace(/[\\/\0]/g, '_') ||
    path.basename(chosen.name);
  const out = path.join(
    os.tmpdir(),
    `lobster-sendme-${Date.now()}-${safeName}`,
  );
  try {
    await runAcc([
      'dropbox',
      'download',
      '--company',
      company,
      '--path',
      chosen.path,
      '--out',
      out,
      '--json',
    ]);
    await sendWhatsAppMedia({
      target,
      mediaPath: out,
      caption: `📄 ${chosen.displayName ?? chosen.name}`,
      accountId,
    });
  } catch (error) {
    return { text: `發送檔案失敗：${errorMessage(error)}` };
  } finally {
    try {
      fs.rmSync(out, { force: true });
    } catch {
      // Best-effort cleanup.
    }
  }
  return { text: '' };
}

async function handleTreeCommand(
  body,
  ctx,
  event,
  companyOverride = null,
) {
  const company = companyOverride || (await currentCompanyCode());
  if (!company) return { text: '搵唔到目前公司。' };
  const accountId = ctx?.accountId ?? DEFAULT_ACCOUNT_ID;
  const target = chatTarget(ctx, event);
  const subPath = String(body ?? '')
    .replace(/^\s*\/?tree\b/i, '')
    .trim();
  const args = ['dropbox', 'tree', '--company', company, '--json'];
  if (subPath) args.push('--path', subPath);
  let result;
  try {
    result = await runAcc(args);
  } catch (error) {
    return {
      text: `Dropbox tree 失敗：${errorMessage(error)}`,
    };
  }
  if (!result?.markdownPath) {
    return { text: 'Dropbox tree 生成失敗。' };
  }
  if (target) {
    await sendWhatsAppMedia({
      target,
      mediaPath: result.markdownPath,
      caption: `🌳 Dropbox tree — ${company}`,
      accountId,
    });
  }
  return {
    text: [
      `🌳 Dropbox tree — ${company}`,
      `${result.folderCount} folders · ${result.fileCount} files`,
      subPath ? `Path: ${subPath}` : '',
      '已發送 Markdown 檔案。',
    ]
      .filter(Boolean)
      .join('\n'),
  };
}


  return {
    handleFiledCommand,
    handleFilesCommand,
    handleGetCommand,
    handleFindCommand,
    handleZipCommand,
    handleBankFileCommand,
    handleSendMeCommand,
    handleTreeCommand,
  };
}
