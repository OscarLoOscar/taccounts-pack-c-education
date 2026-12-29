import { hkNowParts } from './recurring.mjs';

export function createRenewalCommands(deps) {
  const {
    runAcc,
    sendWhatsAppText,
    log,
    errorMessage,
    currentCompanyCode,
    chatTarget,
    DEFAULT_ACCOUNT_ID,
  } = deps;

  let renewalTickRunning = false;

async function renewalTick() {
  if (renewalTickRunning) return;
  renewalTickRunning = true;
  try {
    const now = hkNowParts();
    if (now.hour < 9) return;
    const result = await runAcc([
      'renewal',
      'due',
      '--all',
      '--json',
    ]);
    const due = Array.isArray(result?.due) ? result.due : [];
    for (const item of due) {
      const renewal = item.renewal ?? {};
      const target = renewal.targetGroupJid;
      if (!target) continue;
      const days = Number(item.daysUntil);
      const label =
        renewal.documentType === 'br'
          ? 'BR 續期提醒'
          : '文件到期提醒';
      const remaining =
        days === 0 ? '今日到期' : `剩 ${days} 日`;
      const text = [
        `📄 ${label}：${renewal.name ?? item.company}`,
        `到期日：${renewal.expiryDate}（${remaining}）`,
        '請安排續期，完成後用 /續期 完成 <編號>。',
      ].join('\n');
      try {
        await sendWhatsAppText({
          target,
          text,
          accountId:
            renewal.accountId || DEFAULT_ACCOUNT_ID,
        });
        await runAcc([
          'renewal',
          'mark',
          '--company',
          item.company,
          '--id',
          renewal.id,
          '--checkpoint',
          item.pendingCheckpoints.join(','),
          '--json',
        ]);
        log(
          `renewal reminder sent id=${renewal.id} company=${item.company} checkpoints=${item.pendingCheckpoints.join(',')} days=${days} target=${target}`,
        );
      } catch (error) {
        log(
          `renewal reminder failed id=${renewal.id}: ${errorMessage(
            error,
          )}`,
        );
      }
    }
  } catch (error) {
    log(`renewal scheduler error: ${errorMessage(error)}`);
  } finally {
    renewalTickRunning = false;
  }
}

function startRenewalScheduler() {
  const key = Symbol.for(
    'lobster.accounting.renewalTimer',
  );
  if (globalThis[key]) clearInterval(globalThis[key]);
  globalThis[key] = setInterval(() => {
    void renewalTick();
  }, 30 * 60 * 1000);
  globalThis[key].unref?.();
  void renewalTick();
}

function renewalDaysLabel(expiryDate) {
  const target = Date.parse(`${expiryDate}T00:00:00.000Z`);
  if (!Number.isFinite(target)) return '-';
  const now = new Date(Date.now() + 8 * 3600000);
  const today = Date.parse(
    `${now.toISOString().slice(0, 10)}T00:00:00.000Z`,
  );
  const days = Math.round((target - today) / 86_400_000);
  if (days === 0) return '今日到期';
  return days > 0 ? `剩 ${days} 日` : `已過期 ${-days} 日`;
}

async function handleRenewalCommand(
  body,
  ctx,
  event,
  options = {},
) {
  const text = String(body ?? '')
    .replace(/^\s*\/?renewal\b/i, '')
    .trim();
  const tokens = text.split(/\s+/).filter(Boolean);
  const action = (tokens.shift() ?? 'list').toLowerCase();
  if (options.isGroup && !options.company) {
    return { text: '此群組未綁定公司。' };
  }
  let company = options.company;
  if (!company) company = await currentCompanyCode();
  if (!company) return { text: '搵唔到目前公司。' };

  if (action === 'list' || action === 'status') {
    if (!options.reportReader && !options.companyAdmin) {
      return { text: '⛔ 你嘅 role 唔可以睇續期資料。' };
    }
    const result = await runAcc([
      'renewal',
      'list',
      '--company',
      company,
      '--json',
    ]);
    const rows = Array.isArray(result?.renewals)
      ? result.renewals
      : [];
    if (!rows.length) {
      return { text: '🪪 暫無文件續期記錄。' };
    }
    const lines = [`🪪 文件續期（${company}）`];
    for (const row of rows) {
      const status =
        row.status === 'active'
          ? renewalDaysLabel(row.expiryDate)
          : row.status;
      lines.push(
        `- ${row.expiryDate} ${String(
          row.documentType ?? 'document',
        ).toUpperCase()} ${row.name ?? '-'}（${status}）`,
      );
      lines.push(`  ${row.id}`);
    }
    return { text: lines.join('\n') };
  }

  if (!options.companyAdmin) {
    return {
      text: '⛔ 只有 會計 / ITE 可以管理續期。',
    };
  }

  if (
    action === 'done' ||
    action === 'cancel' ||
    action === 'delete'
  ) {
    const id = tokens[0];
    if (!id) {
      return { text: `用法：/續期 ${action === 'done' ? '完成' : '取消'} <編號>` };
    }
    const command = action === 'done' ? 'done' : 'cancel';
    const result = await runAcc([
      'renewal',
      command,
      '--company',
      company,
      '--id',
      id,
      '--json',
    ]);
    const row = result?.renewal ?? {};
    return {
      text: `✅ ${
        action === 'done' ? '已標記續期完成' : '已取消續期提醒'
      }：${row.expiryDate ?? ''} ${row.name ?? id}`,
    };
  }

  if (action === 'add') {
    const typeRaw = (tokens.shift() ?? 'BR').toLowerCase();
    const expiry = tokens.shift();
    if (!expiry || !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) {
      return {
        text: '用法：/續期 新增 商業登記 2027-03-31 [公司名]',
      };
    }
    const name = tokens.join(' ').trim() || null;
    const args = [
      'renewal',
      'add',
      '--company',
      company,
      '--type',
      typeRaw === 'br' ? 'br' : typeRaw,
      '--expiry',
      expiry,
      '--json',
    ];
    if (name) args.push('--name', name);
    const target = options.isGroup
      ? options.groupId
      : chatTarget(ctx, event);
    if (target) {
      args.push(
        '--group-jid',
        target,
        '--account',
        ctx?.accountId ?? DEFAULT_ACCOUNT_ID,
      );
    }
    const result = await runAcc(args);
    const row = result?.renewal ?? {};
    return {
      text: `✅ 已加入續期：${row.expiryDate ?? expiry} ${
        String(row.documentType ?? typeRaw).toUpperCase()
      } ${row.name ?? name ?? ''}\n提醒：${
        row.remindDays ?? '30,14,7'
      } 日前`,
    };
  }

  return {
    text: [
      '用法：',
      '/續期 清單 — 睇文件到期日',
      '/續期 新增 商業登記 2027-03-31 [公司名] — 人手加入',
      '/續期 完成 <編號> — 標記已續期',
      '/續期 取消 <編號> — 取消提醒',
      '（/入數 咗商業登記文件會自動建立）',
    ].join('\n'),
  };
}


  return {
    handleRenewalCommand,
    startRenewalScheduler,
  };
}
