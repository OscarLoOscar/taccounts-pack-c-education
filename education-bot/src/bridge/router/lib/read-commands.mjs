import { hkNowParts } from './recurring.mjs';

function money(cents) {
  return typeof cents === 'number'
    ? `HK$${(cents / 100).toLocaleString('en-HK', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`
    : '-';
}

function when(value) {
  if (!value) return '-';
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return String(value).slice(0, 16);
  const hk = hkNowParts(ms);
  return `${hk.date} ${hk.hm}`;
}

function today() {
  return hkNowParts().date;
}

function currentMonth() {
  return hkNowParts().date.slice(0, 7);
}

function monthEnd(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  const date = new Date(
    Date.UTC(year, monthNumber, 0),
  );
  return date.toISOString().slice(0, 10);
}

function trimLines(lines, max = 40) {
  if (lines.length <= max) return lines;
  return [
    ...lines.slice(0, max),
    `… +${lines.length - max} more`,
  ];
}

function itemLines(items, format) {
  return (Array.isArray(items) ? items : []).map(format);
}

export function createReadCommands(deps) {
  const {
    runAcc,
    currentCompanyCode,
    errorMessage,
    DEFAULT_ACCOUNT_ID,
  } = deps;

  function parseReadCommand(body, verb) {
    const tokens = String(body ?? '')
      .trim()
      .replace(/^\//, '')
      .split(/\s+/)
      .filter(Boolean);
    const command = (tokens[0] ?? '').toLowerCase();
    const args = tokens.slice(1);
    const action = (args[0] ?? '').toLowerCase();

    if (verb === 'quote') {
      if (action !== 'list' && action !== 'show') return null;
      return { kind: 'quote', action, args: args.slice(1) };
    }
    if (verb === 'invoice') {
      if (
        action !== 'list' &&
        action !== 'show' &&
        action !== 'plan'
      ) {
        return null;
      }
      return { kind: 'invoice', action, args: args.slice(1) };
    }

    const kinds = {
      accounts: 'accounts',
      party: 'party',
      bill: 'bill',
      payment: 'payment',
      journal: 'journal',
      'credit-note': 'creditNote',
      opening: 'opening',
      report: 'report',
      month: 'month',
      year: 'year',
      audit: 'audit',
      bank: 'bank',
      user: 'user',
      dropbox: 'dropbox',
    };
    if (!kinds[verb]) return null;
    return {
      kind: kinds[verb],
      action: action || 'list',
      args: args.slice(1),
      command,
    };
  }

  async function handleReadCommand(
    spec,
    ctx,
    event,
    companyOverride = null,
  ) {
    const company =
      companyOverride || (await currentCompanyCode());
    if (!company) {
      return { text: '搵唔到目前公司。' };
    }
    const acc = (args) =>
      runAcc([...args, '--company', company, '--json']);
    try {
      switch (spec.kind) {
        case 'accounts': {
          const result = await acc(['accounts', 'list']);
          const rows = result.accounts ?? [];
          return {
            text: [
              `📒 Chart of accounts — ${company}`,
              ...itemLines(
                rows,
                (row) =>
                  `- ${row.code} ${row.name_en}${
                    row.name_zh ? ` / ${row.name_zh}` : ''
                  } · ${row.type} · ${row.normal_balance}`,
              ),
            ]
              .slice(0, 41)
              .join('\n'),
          };
        }
        case 'party': {
          const result = await acc(['party', 'list']);
          const filter = spec.args[0]?.toLowerCase();
          let rows = result.parties ?? [];
          if (['customer', 'supplier', 'both'].includes(filter)) {
            rows = rows.filter(
              (row) =>
                row.type === filter || row.type === 'both',
            );
          }
          return {
            text: [
              `👥 Parties — ${company}`,
              ...itemLines(
                rows,
                (row) =>
                  `- ${row.partyNo ?? '-'} ${row.type} ${row.name}`,
              ),
            ]
              .slice(0, 41)
              .join('\n'),
          };
        }
        case 'quote': {
          const number = spec.args[0];
          if (spec.action === 'show') {
            if (!number) {
              return { text: '用法：/報價 睇 <報價號>' };
            }
            const detail = await runAcc([
              'quote',
              'show',
              '--company',
              company,
              '--number',
              number,
              '--json',
            ]);
            const quote = detail.quotation ?? {};
            const lines = [
              `📄 Quote ${quote.number} v${quote.version} [${quote.status}]`,
              `Customer: ${detail.party?.name ?? '-'}`,
              `Date: ${quote.issue_date}  Total: ${money(quote.total_cents)}`,
              'Items:',
              ...itemLines(
                detail.items,
                (item) =>
                  `- ${item.description} × ${item.qty} @ ${money(item.unit_price_cents)} = ${money(item.amount_cents)}`,
              ),
            ];
            return { text: trimLines(lines).join('\n') };
          }
          const rows = await runAcc([
            'quote',
            'list',
            '--company',
            company,
            '--json',
          ]);
          return {
            text: [
              `📄 Quotations — ${company}`,
              ...itemLines(
                rows,
                (row) =>
                  `- ${row.number} v${row.version} [${row.status}] ${row.party_name} ${money(row.total_cents)}`,
              ),
            ]
              .slice(0, 41)
              .join('\n'),
          };
        }
        case 'invoice': {
          const number = spec.args[0];
          if (spec.action === 'plan') {
            if (!number) {
              return { text: '用法：/發票 預覽 <報價版本>' };
            }
            const plan = await runAcc([
              'invoice',
              'plan',
              '--company',
              company,
              '--quote',
              number,
              '--json',
            ]);
            return {
              text: [
                `📋 Invoice plan — ${plan.quote?.number ?? number}`,
                `Action: ${plan.action}`,
                plan.reason ? `Reason: ${plan.reason}` : '',
                plan.existingInvoice
                  ? `Existing: ${plan.existingInvoice.number} [${plan.existingInvoice.status}]`
                  : '',
                plan.pendingPayments?.length
                  ? `Pending payments: ${plan.pendingPayments.length}`
                  : '',
              ]
                .filter(Boolean)
                .join('\n'),
            };
          }
          if (spec.action === 'show') {
            if (!number) {
              return { text: '用法：/發票 睇 <發票號>' };
            }
            const detail = await runAcc([
              'invoice',
              'show',
              '--company',
              company,
              '--number',
              number,
              '--json',
            ]);
            const invoice = detail.invoice ?? {};
            const lines = [
              `🧾 Invoice ${invoice.number} [${invoice.status}]`,
              `Customer: ${detail.party?.name ?? '-'}`,
              `Issue: ${invoice.issue_date}  Due: ${invoice.due_date ?? '-'}`,
              `Total: ${money(invoice.total_cents)}  Paid: ${money(invoice.paid_cents)}  Balance: ${money((invoice.total_cents ?? 0) - (invoice.paid_cents ?? 0) - (invoice.credited_cents ?? 0))}`,
              'Items:',
              ...itemLines(
                detail.items,
                (item) =>
                  `- ${item.description} × ${item.qty} @ ${money(item.unit_price_cents)} = ${money(item.amount_cents)}`,
              ),
            ];
            return { text: trimLines(lines).join('\n') };
          }
          const result = await acc(['invoice', 'list']);
          return {
            text: [
              `🧾 Invoices — ${company}`,
              ...itemLines(
                result.invoices,
                (row) =>
                  `- ${row.number} [${row.status}] ${row.party_name} ${row.issue_date} total ${money(row.total_cents)} balance ${money(row.balance_cents)}`,
              ),
            ]
              .slice(0, 41)
              .join('\n'),
          };
        }
        case 'bill': {
          const number = spec.args[0];
          if (spec.action === 'show') {
            if (!number) {
              return { text: '用法：/供應商單 睇 <單號>' };
            }
            const detail = await runAcc([
              'bill',
              'show',
              '--company',
              company,
              '--number',
              number,
              '--json',
            ]);
            const bill = detail.bill ?? {};
            return {
              text: trimLines([
                `🧾 Bill ${bill.number} [${bill.status}]`,
                `Supplier: ${detail.party?.name ?? '-'}`,
                `Date: ${bill.bill_date}  Due: ${bill.due_date ?? '-'}`,
                `Total: ${money(bill.total_cents)}  Paid: ${money(bill.paid_cents)}  Balance: ${money((bill.total_cents ?? 0) - (bill.paid_cents ?? 0))}`,
                'Items:',
                ...itemLines(
                  detail.items,
                  (item) =>
                    `- ${item.description} × ${item.qty} @ ${money(item.unit_price_cents)} = ${money(item.amount_cents)}`,
                ),
              ]).join('\n'),
            };
          }
          const result = await acc(['bill', 'list']);
          return {
            text: [
              `🧾 Supplier bills — ${company}`,
              ...itemLines(
                result.bills,
                (row) =>
                  `- ${row.number} [${row.status}] ${row.party_name} ${row.bill_date} total ${money(row.total_cents)} balance ${money(row.balance_cents)}`,
              ),
            ]
              .slice(0, 41)
              .join('\n'),
          };
        }
        case 'payment': {
          const id = spec.args[0];
          if (spec.action === 'show') {
            if (!id) {
              return { text: '用法：/收支 睇 <編號>' };
            }
            const detail = await runAcc([
              'payment',
              'show',
              '--company',
              company,
              '--id',
              id,
              '--json',
            ]);
            const payment = detail.payment ?? {};
            return {
              text: trimLines([
                `💳 Payment ${payment.number ?? payment.id} [${payment.status}]`,
                `Direction: ${payment.direction}  Party: ${detail.party?.name ?? '-'}`,
                `Date: ${payment.payment_date}  Amount: ${money(payment.amount_cents)}`,
                ...itemLines(
                  detail.allocations,
                  (row) =>
                    `- ${row.invoice_number ?? row.bill_number ?? '-'} ${money(row.amount_cents)}`,
                ),
              ]).join('\n'),
            };
          }
          const result = await acc(['payment', 'list']);
          return {
            text: [
              `💳 Payments — ${company}`,
              ...itemLines(
                result.payments,
                (row) =>
                  `- ${row.number ?? row.id} [${row.status}] ${row.direction} ${row.party_name ?? '-'} ${row.payment_date} ${money(row.amount_cents)}`,
              ),
            ]
              .slice(0, 41)
              .join('\n'),
          };
        }
        case 'journal': {
          const id = spec.args[0];
          if (spec.action === 'show') {
            if (!id) {
              return { text: '用法：/分錄 睇 <編號>' };
            }
            const detail = await runAcc([
              'journal',
              'show',
              '--company',
              company,
              '--id',
              id,
              '--json',
            ]);
            const lines = detail.lines ?? [];
            return {
              text: trimLines([
                `📘 Journal ${detail.entry?.entry_no ?? detail.entry_no} [${detail.entry?.status ?? detail.status}]`,
                `Date: ${detail.entry?.entry_date ?? detail.entry_date}  Memo: ${detail.entry?.memo ?? detail.memo ?? '-'}`,
                ...itemLines(
                  lines,
                  (line) =>
                    `- ${line.account_code} ${line.account_name} Dr ${money(line.debit_cents)} Cr ${money(line.credit_cents)}`,
                ),
              ]).join('\n'),
            };
          }
          const month = spec.args[0] || currentMonth();
          const result = await runAcc([
            'journal',
            'list',
            '--company',
            company,
            '--month',
            month,
            '--json',
          ]);
          return {
            text: [
              `📘 Journal ${month} — ${company}`,
              ...itemLines(
                result.entries,
                (row) =>
                  `- ${row.entry_date} ${row.entry_no} [${row.status}] ${row.source_type} ${row.memo ?? ''}`,
              ),
            ]
              .slice(0, 41)
              .join('\n'),
          };
        }
        case 'creditNote': {
          const number = spec.args[0];
          if (spec.action === 'show') {
            if (!number) {
              return { text: '用法：/退款單 睇 <編號>' };
            }
            const detail = await runAcc([
              'credit-note',
              'show',
              '--company',
              company,
              '--number',
              number,
              '--json',
            ]);
            const cn = detail.creditNote ?? {};
            return {
              text: trimLines([
                `📘 Credit note ${cn.number} [${cn.status}]`,
                `Invoice: ${detail.invoiceNumber ?? '-'}  Customer: ${detail.party?.name ?? '-'}`,
                `Date: ${cn.issue_date}  Total: ${money(cn.total_cents)}  Applied: ${money(cn.applied_cents)}`,
                ...itemLines(
                  detail.applications,
                  (row) =>
                    `- ${row.invoice_number} ${money(row.amount_cents)}`,
                ),
              ]).join('\n'),
            };
          }
          const unapplied = spec.args.includes('unapplied');
          const result = await runAcc([
            'credit-note',
            'list',
            '--company',
            company,
            '--json',
            ...(unapplied ? ['--unapplied'] : []),
          ]);
          return {
            text: [
              `📘 Credit notes — ${company}`,
              ...itemLines(
                result.creditNotes,
                (row) =>
                  `- ${row.number} [${row.status}] ${row.invoice_number ?? '-'} ${row.party_name ?? '-'} ${money(row.total_cents)} applied ${money(row.applied_cents)}`,
              ),
            ]
              .slice(0, 41)
              .join('\n'),
          };
        }
        case 'opening': {
          const year =
            (spec.action === 'show'
              ? spec.args[0]
              : /^\d{4}$/.test(spec.action)
                ? spec.action
                : spec.args[0]) || hkNowParts().year;
          const result = await runAcc([
            'opening',
            'show',
            '--company',
            company,
            '--year',
            String(year),
            '--json',
          ]);
          return {
            text: [
              `📂 Opening FY${result.fiscalYear ?? year} — ${company}`,
              `Balances: ${result.balances?.length ?? 0}  AR/AP items: ${result.items?.length ?? 0}`,
              `Debit ${money(result.totalDebitCents)} / Credit ${money(result.totalCreditCents)}`,
              result.journal
                ? `Journal: ${result.journal.entry_no ?? result.journal.id}`
                : 'Journal: not posted',
            ].join('\n'),
          };
        }
        case 'report': {
          const type = spec.action;
          const args = spec.args;
          if (type === 'trial-balance') {
            const asOf = args[0] || today();
            const result = await runAcc([
              'report',
              'trial-balance',
              '--company',
              company,
              '--as-of',
              asOf,
              '--json',
            ]);
            return {
              text: trimLines([
                `📊 Trial balance ${asOf} — ${company}`,
                ...itemLines(
                  result.rows,
                  (row) =>
                    `- ${row.account_code} ${row.account_name} Dr ${money(row.debit_cents)} Cr ${money(row.credit_cents)}`,
                ),
                `TOTAL Dr ${money(result.totalDebitCents)} Cr ${money(result.totalCreditCents)}`,
              ]).join('\n'),
            };
          }
          if (type === 'cashbook') {
            const month = args[0] || currentMonth();
            const account = args[1] || '1010';
            const result = await runAcc([
              'report',
              'cashbook',
              '--company',
              company,
              '--month',
              month,
              '--account',
              account,
              '--json',
            ]);
            return {
              text: trimLines([
                `📊 Cash book ${result.accountCode} ${month}`,
                `Opening ${money(result.openingBalanceCents)}`,
                ...itemLines(
                  result.rows,
                  (row) =>
                    `- ${row.entry_date} ${row.entry_no} ${row.memo ?? row.description ?? ''} in ${money(row.debit_cents)} out ${money(row.credit_cents)} bal ${money(row.balance_cents)}`,
                ),
                `In ${money(result.totalInCents)} Out ${money(result.totalOutCents)} Closing ${money(result.closingBalanceCents)}`,
              ]).join('\n'),
            };
          }
          if (type === 'journal') {
            const month = args[0] || currentMonth();
            const result = await runAcc([
              'report',
              'journal',
              '--company',
              company,
              '--month',
              month,
              '--json',
            ]);
            return {
              text: trimLines([
                `📊 General journal ${month} — ${company}`,
                ...itemLines(
                  result.entries,
                  (row) =>
                    `- ${row.entry_date} ${row.entry_no} [${row.status}] ${row.memo ?? ''}`,
                ),
              ]).join('\n'),
            };
          }
          if (type === 'ar-aging' || type === 'ap-aging') {
            const asOf = args[0] || today();
            const result = await runAcc([
              'report',
              type,
              '--company',
              company,
              '--as-of',
              asOf,
              '--json',
            ]);
            return {
              text: trimLines([
                `📊 ${type.toUpperCase()} aging ${asOf} — ${company}`,
                ...itemLines(
                  result.parties,
                  (row) =>
                    `- ${row.partyName} current ${money(row.current)} 1-30 ${money(row.days1to30)} 31-60 ${money(row.days31to60)} 61-90 ${money(row.days61to90)} 90+ ${money(row.days90plus)} total ${money(row.total)}`,
                ),
                `Total ${money(result.totals?.total ?? 0)}`,
              ]).join('\n'),
            };
          }
          if (type === 'pnl') {
            const month = args[0] || currentMonth();
            const from = args[1] || `${month}-01`;
            const to = args[2] || monthEnd(month);
            const result = await runAcc([
              'report',
              'pnl',
              '--company',
              company,
              '--from',
              from,
              '--to',
              to,
              '--json',
            ]);
            return {
              text: trimLines([
                `📊 P&L ${from} to ${to} — ${company}`,
                ...itemLines(
                  result.income,
                  (row) =>
                    `- Income ${row.account_code} ${row.account_name} ${money(row.amount_cents)}`,
                ),
                ...itemLines(
                  result.expenses,
                  (row) =>
                    `- Expense ${row.account_code} ${row.account_name} ${money(row.amount_cents)}`,
                ),
                `Income ${money(result.totalIncomeCents)} Expenses ${money(result.totalExpenseCents)} Net ${money(result.netProfitCents)}`,
              ]).join('\n'),
            };
          }
          if (type === 'balance-sheet') {
            const asOf = args[0] || today();
            const result = await runAcc([
              'report',
              'balance-sheet',
              '--company',
              company,
              '--as-of',
              asOf,
              '--json',
            ]);
            return {
              text: trimLines([
                `📊 Balance sheet ${asOf} — ${company}`,
                ...itemLines(
                  result.assets?.rows,
                  (row) =>
                    `- Asset ${row.account_code} ${row.account_name} ${money(row.amount_cents)}`,
                ),
                ...itemLines(
                  result.liabilities?.rows,
                  (row) =>
                    `- Liability ${row.account_code} ${row.account_name} ${money(row.amount_cents)}`,
                ),
                ...itemLines(
                  result.equity?.rows,
                  (row) =>
                    `- Equity ${row.account_code} ${row.account_name} ${money(row.amount_cents)}`,
                ),
                `Assets ${money(result.assets?.totalCents ?? 0)} = Liabilities ${money(result.liabilities?.totalCents ?? 0)} + Equity ${money(result.equity?.totalCents ?? 0)} ${result.balanced ? 'BALANCED' : 'OUT OF BALANCE'}`,
              ]).join('\n'),
            };
          }
          return {
            text:
              '用法：/報表 試算表|損益表|資產負債表|應收帳齡|應付帳齡|現金簿|日記帳',
          };
        }
        case 'month': {
          if (spec.action === 'check') {
            const month = spec.args[0] || currentMonth();
            const check = await runAcc([
              'month',
              'check',
              '--company',
              company,
              '--month',
              month,
              '--json',
            ]);
            return {
              text: [
                `📅 Month check ${check.yearMonth}`,
                `Ledger balanced: ${check.ledgerBalanced ? 'YES' : 'NO'}`,
                `Draft entries: ${check.draftEntries}`,
                ...itemLines(
                  check.banks,
                  (bank) =>
                    `- ${bank.accountCode}: diff ${money(bank.differenceCents)} unmatched ${bank.unmatchedCount}`,
                ),
                `Ready: ${check.ready ? 'YES' : 'NO'}`,
              ].join('\n'),
            };
          }
          const result = await acc(['month', 'list']);
          return {
            text: [
              `📅 Month closings — ${company}`,
              ...itemLines(
                result.closings,
                (row) =>
                  `- ${row.year_month} [${row.status}] ${when(row.closed_at)}`,
              ),
            ]
              .slice(0, 41)
              .join('\n'),
          };
        }
        case 'year': {
          if (spec.action === 'show') {
            const year = spec.args[0] || String(hkNowParts().year);
            const detail = await runAcc([
              'year',
              'show',
              '--company',
              company,
              '--year',
              year,
              '--json',
            ]);
            return {
              text: [
                `📅 Fiscal year ${detail.closing?.fiscal_year ?? year} [${detail.closing?.status ?? '-'}]`,
                `${detail.closing?.start_date ?? '-'} to ${detail.closing?.end_date ?? '-'}`,
                `Net income: ${money(detail.closing?.net_income_cents ?? 0)}`,
                detail.journal
                  ? `Closing journal: ${detail.journal.entry_no}`
                  : 'Closing journal: none',
              ].join('\n'),
            };
          }
          const result = await acc(['year', 'list']);
          return {
            text: [
              `📅 Fiscal year closings — ${company}`,
              ...itemLines(
                result.closings,
                (row) =>
                  `- FY${row.fiscal_year} [${row.status}] net ${money(row.net_income_cents)}`,
              ),
            ]
              .slice(0, 41)
              .join('\n'),
          };
        }
        case 'audit': {
          const extra = [];
          for (let index = 0; index < spec.args.length; index += 1) {
            const token = spec.args[index];
            if (
              token === '--from' ||
              token === '--to' ||
              token === '--action' ||
              token === '--entity-type' ||
              token === '--entity-id' ||
              token === '--limit'
            ) {
              extra.push(token, spec.args[index + 1] ?? '');
              index += 1;
            }
          }
          const rows = await runAcc([
            'audit',
            'list',
            '--company',
            company,
            '--json',
            ...extra,
          ]);
          return {
            text: [
              `📜 Audit log — ${company}`,
              ...itemLines(
                rows,
                (row) =>
                  `- ${when(row.created_at)} ${row.action} ${row.entity_type ?? '-'}:${row.entity_id ?? '-'}`,
              ),
            ]
              .slice(0, 41)
              .join('\n'),
          };
        }
        case 'bank': {
          if (spec.action === 'adapters') {
            const result = await runAcc([
              'bank',
              'adapters',
              '--json',
            ]);
            return {
              text: [
                '🏦 Bank CSV adapters',
                ...itemLines(
                  result.adapters,
                  (row) => `- ${row.name}: ${row.label}`,
                ),
              ].join('\n'),
            };
          }
          if (spec.action === 'reconciliation') {
            const month = spec.args[0] || currentMonth();
            const result = await runAcc([
              'bank',
              'reconciliation',
              '--company',
              company,
              '--month',
              month,
              '--json',
            ]);
            return {
              text: [
                `🏦 Bank reconciliation ${result.accountCode} ${month}`,
                `Ledger ${money(result.ledgerMovementCents)} / Statement ${money(result.statementMovementCents)}`,
                `Difference ${money(result.differenceCents)}  Unmatched ${result.unmatchedCount}`,
              ].join('\n'),
            };
          }
          const month = spec.args[0] || currentMonth();
          const result = await runAcc([
            'bank',
            'list',
            '--company',
            company,
            '--month',
            month,
            '--json',
          ]);
          return {
            text: [
              `🏦 Bank transactions ${month} — ${company}`,
              ...itemLines(
                result.transactions,
                (row) =>
                  `- ${row.txn_date} ${row.account_code} ${row.description} ${money(row.amount_cents)} [${row.status}]`,
              ),
            ]
              .slice(0, 41)
              .join('\n'),
          };
        }
        case 'user': {
          if (spec.action === 'invites') {
            const rows = await acc(['user', 'invites']);
            return {
              text: [
                `👤 Invites — ${company}`,
                ...itemLines(
                  rows,
                  (row) =>
                    `- ${row.phone_e164} ${row.role} [${row.status}] ${when(row.expires_at)}`,
                ),
              ]
                .slice(0, 41)
                .join('\n'),
            };
          }
          const rows = await acc(['user', 'list']);
          return {
            text: [
              `👤 Users — ${company}`,
              ...itemLines(
                rows,
                (row) =>
                  `- ${row.phone ?? '-'} ${row.name} ${row.role} [${row.status}]`,
              ),
            ]
              .slice(0, 41)
              .join('\n'),
          };
        }
        case 'dropbox': {
          if (spec.action === 'backups') {
            const result = await runAcc([
              'dropbox',
              'backups',
              '--company',
              company,
              '--json',
            ]);
            return {
              text: [
                `☁️ Dropbox backups — ${company}`,
                ...itemLines(
                  result.backups,
                  (row) =>
                    `- ${row.path_display ?? row.name} ${row.size ?? ''}`,
                ),
              ]
                .slice(0, 41)
                .join('\n'),
            };
          }
          if (spec.action === 'platform-backups') {
            const result = await runAcc([
              'dropbox',
              'platform-backups',
              '--json',
            ]);
            return {
              text: [
                '☁️ Platform backups',
                ...itemLines(
                  result.backups,
                  (row) =>
                    `- ${row.path_display ?? row.name} ${row.size ?? ''}`,
                ),
              ]
                .slice(0, 41)
                .join('\n'),
            };
          }
          const status = await acc(['dropbox', 'status']);
          return {
            text: [
              `☁️ Dropbox — ${company}`,
              `Connected: ${status.connected ? 'YES' : 'NO'}`,
              status.connection
                ? `Account: ${status.connection.accountId ?? '-'}`
                : '',
              status.connection
                ? `Root: ${status.connection.rootPath ?? '-'}`
                : '',
              status.connection
                ? `Status: ${status.connection.status ?? '-'}`
                : '',
            ]
              .filter(Boolean)
              .join('\n'),
          };
        }
        case 'group': {
          const result = await acc(['group', 'find']);
          return {
            text: [
              `👥 Groups — ${company}`,
              ...itemLines(
                result.groups,
                (row) =>
                  `- ${row.groupJid ?? row.group_jid ?? '-'} ${row.label ?? ''} [${row.status ?? '-'}]`,
              ),
            ].join('\n'),
          };
        }
        default:
          return null;
      }
    } catch (error) {
      return {
        text: `讀取失敗：${errorMessage(error)}`,
      };
    }
  }

  return {
    parseReadCommand,
    handleReadCommand,
  };
}

// Kept for callers that want the default account id without importing the
// router runtime constants.
export const READ_DEFAULT_ACCOUNT = 'test01';
