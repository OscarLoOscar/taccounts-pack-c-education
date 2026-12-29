import path from 'node:path';
import type { Db } from '../db/connection.ts';
import type { CompanyRow } from '../repositories/platform-repo.ts';
import {
  addDays,
  monthRange,
  nowISO,
  todayISO,
} from '../lib/dates.ts';
import { listAuditLog } from '../services/audit.ts';
import { generalJournal } from '../services/reports.ts';
import {
  balanceSheet,
  compareProfitAndLoss,
  profitAndLoss,
  trialBalance,
} from '../services/reports.ts';
import { getMonthClosing, listMonthClosings } from '../services/month-end.ts';
import { writeArtifact, type PdfArtifact, type PdfContext } from './documents.ts';
import { escapeHtml } from './html.ts';

export const REPORT_PDF_TYPES = [
  'journal-logic',
  'asset-classification',
  'ad-spend',
  'cost-reduction',
  'profitability',
  'automation-efficiency',
  'company-workflow',
] as const;

export type ReportPdfType = (typeof REPORT_PDF_TYPES)[number];

export const REPORT_PDF_META: Record<
  ReportPdfType,
  { title: string; subtitle: string; ecst: string }
> = {
  'journal-logic': {
    title: '會計入帳邏輯',
    subtitle: '營商智庫 · Journal entry logic',
    ecst: '#88 營商智庫：會計入帳邏輯',
  },
  'asset-classification': {
    title: '有形資產與無形資產',
    subtitle: '營商智庫 · Asset classification',
    ecst: '#98 營商智庫：有形資產與無形資產',
  },
  'ad-spend': {
    title: '廣告費報告',
    subtitle: '究竟今次 FB／IG 廣告使咗幾多錢？',
    ecst: '#20 究竟今次 FB／IG 廣告使咗幾多錢？',
  },
  'cost-reduction': {
    title: '成本控制分析',
    subtitle: '點樣減低成本？',
    ecst: '#3 點樣減低成本？',
  },
  profitability: {
    title: '盈利能力分析',
    subtitle: '最賺錢的生意是甚麼？',
    ecst: '#35 最賺錢的生意是甚麼？',
  },
  'automation-efficiency': {
    title: 'AI 商業應用及 ERP 效率提升',
    subtitle: 'Automation efficiency',
    ecst: '#109 AI 商業應用及 ERP 效率提升',
  },
  'company-workflow': {
    title: '中大型公司服務流程',
    subtitle: '流程／設定／審計摘要',
    ecst: '#4 中大型公司服務流程',
  },
};

export type ReportPdfColumn = {
  key: string;
  label: string;
  align?: 'left' | 'right';
  width?: string;
};

export type ReportPdfSection = {
  heading: string;
  description?: string;
  kpis?: { label: string; value: string }[];
  paragraphs?: string[];
  columns?: ReportPdfColumn[];
  rows?: Record<string, string>[];
  totals?: Record<string, string>;
  bullets?: string[];
};

export type ReportPdfView = {
  type: ReportPdfType;
  title: string;
  subtitle: string;
  period: string;
  company: { name: string; code: string; brNumber?: string | null };
  generatedAt: string;
  sections: ReportPdfSection[];
  notes?: string[];
};

function money(cents: number): string {
  return formatCentsSafe(cents);
}

function formatCentsSafe(cents: number): string {
  // Local copy of money formatting to avoid circular imports at type level.
  const sign = cents < 0 ? '-' : '';
  const absolute = Math.abs(Math.trunc(cents));
  const whole = Math.floor(absolute / 100);
  const fraction = String(absolute % 100).padStart(2, '0');
  return `${sign}${whole.toLocaleString('en-HK')}.${fraction}`;
}

function pct(numerator: number, denominator: number): string {
  if (!denominator) return '0.0%';
  return `${((numerator / denominator) * 100).toFixed(1)}%`;
}

function prevMonthOf(period: string): string {
  const [y = 1970, m = 1] = period.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function accountKind(code: string): string {
  switch (code.slice(0, 1)) {
    case '1':
      return '資產';
    case '2':
      return '負債';
    case '3':
      return '資本';
    case '4':
      return '收入';
    case '5':
      return '銷貨成本';
    case '6':
      return '費用';
    default:
      return '其他';
  }
}

const INTANGIBLE_RE =
  /無形|專利|商標|版權|著作權|軟件|軟體|授權|特許|Intangible|Patent|Trademark|Copyright|Software|Licen[cs]e/i;

export function isIntangibleAssetName(code: string, name: string): boolean {
  return code.startsWith('18') || INTANGIBLE_RE.test(name);
}

function stamp(): string {
  return nowISO().replace('T', ' ').slice(0, 19) + ' UTC';
}

function latestAuditSummary(
  db: Db,
  from: string,
  to: string,
): { action: string; count: number }[] {
  const rows = listAuditLog(db, { from, to, limit: 5000 });
  const counts = new Map<string, number>();
  for (const row of rows) {
    counts.set(row.action, (counts.get(row.action) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([action, count]) => ({ action, count }))
    .sort((a, b) => b.count - a.count);
}

export function buildReportPdfView(
  db: Db,
  company: CompanyRow,
  type: ReportPdfType,
  period: string,
): ReportPdfView {
  monthRange(period); // validates YYYY-MM
  const meta = REPORT_PDF_META[type];
  const range = monthRange(period);
  const from = range.start;
  const to = addDays(range.endExclusive, -1);
  const prev = prevMonthOf(period);
  const prevRange = monthRange(prev);
  const prevFrom = prevRange.start;
  const prevTo = addDays(prevRange.endExclusive, -1);
  const generatedAt = stamp();
  const companyView = {
    name: company.legal_name,
    code: company.code,
    brNumber: company.br_number,
  };
  const base = {
    type,
    title: meta.title,
    subtitle: meta.subtitle,
    period,
    company: companyView,
    generatedAt,
  };

  switch (type) {
    case 'journal-logic': {
      const journal = generalJournal(db, { month: period });
      const postedEntries = journal.entries.filter((entry) => entry.status === 'posted');
      let tb: ReturnType<typeof trialBalance> | null = null;
      let tbError: string | null = null;
      try {
        tb = trialBalance(db, to);
      } catch (error) {
        tbError = error instanceof Error ? error.message : String(error);
      }
      const sections: ReportPdfSection[] = [
        {
          heading: '試算表影響（截至期末）',
          description:
            '每筆分錄必須 Σ 借方 = Σ 貸方；以下為截至月底之累計餘額，用於驗證入帳後帳目仍然平衡。',
          kpis: [
            { label: '本期分錄數', value: String(postedEntries.length) },
            {
              label: '借方合計',
              value: tb ? `HK$ ${money(tb.totalDebitCents)}` : '—',
            },
            {
              label: '貸方合計',
              value: tb ? `HK$ ${money(tb.totalCreditCents)}` : '—',
            },
            {
              label: '借貸平衡',
              value: tbError ? '否' : tb ? (tb.totalDebitCents === tb.totalCreditCents ? '是' : '否') : '—',
            },
          ],
          paragraphs: tbError ? [`試算表錯誤：${tbError}`] : undefined,
          columns: [
            { key: 'code', label: '科目 Code', width: '12%' },
            { key: 'name', label: '科目名稱' },
            { key: 'debit', label: '借方 Dr', align: 'right' },
            { key: 'credit', label: '貸方 Cr', align: 'right' },
          ],
          rows: (tb?.rows ?? []).map((row) => ({
            code: row.account_code,
            name: row.account_name,
            debit: row.debit_cents ? money(row.debit_cents) : '',
            credit: row.credit_cents ? money(row.credit_cents) : '',
          })),
          totals: tb
            ? {
                code: '合計 Total',
                name: '',
                debit: money(tb.totalDebitCents),
                credit: money(tb.totalCreditCents),
              }
            : undefined,
        },
      ];
      for (const entry of postedEntries.slice(0, 12)) {
        const explanation = entry.lines
          .map((line) => {
            const kind = accountKind(line.account_code);
            const isDebit = line.debit_cents > 0;
            const amount = isDebit ? line.debit_cents : line.credit_cents;
            const effect =
              (kind === '資產' || kind === '費用' || kind === '銷貨成本') ===
              isDebit
                ? '增加'
                : '減少';
            return `${isDebit ? '借方 Dr' : '貸方 Cr'} ${line.account_code} ${line.account_name}（${kind}）HK$${money(amount)} → ${kind}${effect}`;
          })
          .join('；');
        sections.push({
          heading: `分錄 ${entry.entry_no} · ${entry.entry_date} · ${entry.memo ?? ''}`,
          paragraphs: [`${explanation}。`],
          columns: [
            { key: 'account', label: '科目 Account' },
            { key: 'debit', label: '借方 Dr', align: 'right' },
            { key: 'credit', label: '貸方 Cr', align: 'right' },
          ],
          rows: entry.lines.map((line) => ({
            account: `${line.account_code} ${line.account_name}${line.description ? ` · ${line.description}` : ''}`,
            debit: line.debit_cents ? money(line.debit_cents) : '',
            credit: line.credit_cents ? money(line.credit_cents) : '',
          })),
        });
      }
      if (postedEntries.length === 0) {
        sections.push({
          heading: '本期分錄',
          paragraphs: ['本期未有任何已過帳分錄，因此未能展示入帳示例。'],
        });
      }
      return {
        ...base,
        sections,
        notes: [
          '資料來源：journal_entries / journal_lines（已過帳）及 accounts 科目表。',
          '教學重點：資產及費用增加記借方；負債、資本及收入增加記貸方。',
        ],
      };
    }

    case 'asset-classification': {
      const bs = balanceSheet(db, to);
      const tangible = bs.assets.rows.filter(
        (row) => !isIntangibleAssetName(row.account_code, row.account_name),
      );
      const intangible = bs.assets.rows.filter((row) =>
        isIntangibleAssetName(row.account_code, row.account_name),
      );
      const tangibleTotal = tangible.reduce((s, r) => s + r.amount_cents, 0);
      const intangibleTotal = intangible.reduce((s, r) => s + r.amount_cents, 0);
      const total = tangibleTotal + intangibleTotal;
      const tableRows = (rows: typeof tangible) =>
        rows.map((row) => ({
          code: row.account_code,
          name: row.account_name,
          balance: money(row.amount_cents),
        }));
      const columns = [
        { key: 'code', label: '科目 Code', width: '12%' },
        { key: 'name', label: '科目名稱' },
        { key: 'balance', label: '期末餘額 Balance', align: 'right' as const },
      ];
      return {
        ...base,
        sections: [
          {
            heading: '資產分類摘要',
            description:
              '依資產負債表（截至月底）分類。科目代碼 18xx 或名稱含專利／商標／版權／軟件授權等歸入無形資產。',
            kpis: [
              { label: '有形資產', value: `HK$ ${money(tangibleTotal)}` },
              { label: '無形資產', value: `HK$ ${money(intangibleTotal)}` },
              { label: '資產總額', value: `HK$ ${money(total)}` },
              { label: '無形佔比', value: pct(intangibleTotal, total) },
            ],
          },
          {
            heading: '有形資產 / Tangible assets',
            description:
              '包括現金、銀行存款、應收帳款、存貨、固定資產（扣除累計折舊）等。',
            columns,
            rows: tableRows(tangible),
            totals: { code: '合計', name: '', balance: money(tangibleTotal) },
          },
          {
            heading: '無形資產 / Intangible assets',
            description:
              '沒有實體形態但具經濟價值嘅資產（例如 1801 無形資產）。無形資產一般按可使用年期攤銷。',
            columns,
            rows: tableRows(intangible),
            totals: { code: '合計', name: '', balance: money(intangibleTotal) },
          },
        ],
        notes: [
          '分類規則：科目代碼 18xx 或名稱符合無形資產關鍵字 → 無形資產；其餘資產科目（包括累計折舊）→ 有形資產。',
          '累計折舊（1510）為資產抵減科目，以負數顯示屬正常。',
          '如公司科目表未建立無形資產科目（例如 1801 無形資產），無形資產會顯示 0。',
        ],
      };
    }

    case 'ad-spend': {
      const pl = profitAndLoss(db, { from, to });
      const plPrev = profitAndLoss(db, { from: prevFrom, to: prevTo });
      const pickAdAccount = (
        rows: { account_code: string; account_name: string; amount_cents: number }[],
      ) => {
        const exact = rows.find((r) => r.account_code === '6202');
        if (exact) return exact;
        const marketing = rows.find((r) => /廣告|廣告費|Marketing|市場推廣|Advertising/i.test(r.account_name));
        return marketing;
      };
      const current = pickAdAccount(pl.expenses);
      const previous = pickAdAccount(plPrev.expenses);
      const accountCode = current?.account_code ?? '6202';
      const accountName = current?.account_name ?? '廣告費';
      const spend = current?.amount_cents ?? 0;
      const prevSpend = previous?.amount_cents ?? 0;
      const change = spend - prevSpend;
      const journal = generalJournal(db, { month: period });
      const entries = journal.entries
        .filter((entry) => entry.status === 'posted')
        .map((entry) => {
          const lines = entry.lines.filter(
            (line) => line.account_code === accountCode,
          );
          if (!lines.length) return null;
          const amount = lines.reduce(
            (sum, line) => sum + line.debit_cents - line.credit_cents,
            0,
          );
          return {
            date: entry.entry_date,
            entryNo: entry.entry_no,
            description: entry.memo ?? lines[0]?.description ?? '',
            amount,
          };
        })
        .filter((row): row is NonNullable<typeof row> => row !== null);
      const revenue = pl.totalIncomeCents;
      return {
        ...base,
        sections: [
          {
            heading: '廣告費摘要',
            description: `科目 ${accountCode} ${accountName} 於 ${period} 之借方淨額。`,
            kpis: [
              { label: `廣告費支出（${accountCode}）`, value: `HK$ ${money(spend)}` },
              { label: '佔營業收入', value: pct(spend, revenue) },
              { label: '相關分錄數', value: String(entries.length) },
              {
                label: '較上期變動',
                value: `${change >= 0 ? '+' : '-'}HK$ ${money(Math.abs(change))}${prevSpend ? `（${pct(change, prevSpend)}）` : ''}`,
              },
            ],
          },
          {
            heading: '廣告費明細',
            columns: [
              { key: 'date', label: '日期 Date', width: '14%' },
              { key: 'entryNo', label: '分錄 #', width: '14%' },
              { key: 'description', label: '摘要' },
              { key: 'amount', label: '金額 Amount', align: 'right', width: '18%' },
            ],
            rows: entries.map((entry) => ({
              date: entry.date,
              entryNo: entry.entryNo,
              description: entry.description,
              amount: money(entry.amount),
            })),
            totals: {
              date: '合計 Total',
              entryNo: '',
              description: '',
              amount: money(spend),
            },
          },
          {
            heading: '廣告費佔收入比例',
            columns: [
              { key: 'item', label: '項目' },
              { key: 'amount', label: '金額 HK$', align: 'right' },
            ],
            rows: [
              { item: '營業收入 Revenue', amount: money(revenue) },
              { item: `廣告費 ${accountCode}`, amount: money(spend) },
              { item: '廣告費佔收入', amount: pct(spend, revenue) },
            ],
          },
        ],
        notes: [
          '廣告費以本期已過帳分錄計算（借方 − 貸方）。',
          '如科目表採用 6202 廣告費會直接使用；否則會自動比對名稱含「廣告／市場推廣／Marketing」之費用科目。',
        ],
      };
    }

    case 'cost-reduction': {
      const comparison = compareProfitAndLoss(db, {
        current: { from, to },
        previous: { from: prevFrom, to: prevTo },
      });
      const rows = [...comparison.expenses]
        .map((row) => ({
          ...row,
          change: row.current_cents - row.previous_cents,
        }))
        .sort((a, b) => b.current_cents - a.current_cents);
      const totalCurrent = rows.reduce((s, r) => s + r.current_cents, 0);
      const totalPrevious = rows.reduce((s, r) => s + r.previous_cents, 0);
      const totalChange = totalCurrent - totalPrevious;
      const increase = rows
        .filter((r) => r.change > 0)
        .sort((a, b) => b.change - a.change);
      const decrease = rows
        .filter((r) => r.change < 0)
        .sort((a, b) => a.change - b.change);
      return {
        ...base,
        sections: [
          {
            heading: '費用變動摘要',
            description: `本期（${period}）費用與上一期（${prev}）比較。`,
            kpis: [
              { label: '本期費用總額', value: `HK$ ${money(totalCurrent)}` },
              { label: '上期費用總額', value: `HK$ ${money(totalPrevious)}` },
              {
                label: '變動',
                value: `${totalChange >= 0 ? '+' : '-'}HK$ ${money(Math.abs(totalChange))}`,
              },
              { label: '變動率', value: pct(totalChange, totalPrevious) },
            ],
          },
          {
            heading: '費用科目明細（按本期金額排序）',
            columns: [
              { key: 'code', label: '科目', width: '10%' },
              { key: 'name', label: '名稱' },
              { key: 'current', label: '本期', align: 'right' },
              { key: 'previous', label: '上期', align: 'right' },
              { key: 'change', label: '變動', align: 'right' },
              { key: 'pct', label: '變動 %', align: 'right' },
            ],
            rows: rows.map((row) => ({
              code: row.account_code,
              name: row.account_name,
              current: money(row.current_cents),
              previous: money(row.previous_cents),
              change: `${row.change >= 0 ? '+' : '-'}${money(Math.abs(row.change))}`,
              pct:
                row.previous_cents === 0
                  ? row.current_cents === 0
                    ? '0.0%'
                    : '新增'
                  : pct(row.change, row.previous_cents),
            })),
            totals: {
              code: '合計',
              name: '',
              current: money(totalCurrent),
              previous: money(totalPrevious),
              change: `${totalChange >= 0 ? '+' : '-'}${money(Math.abs(totalChange))}`,
              pct: pct(totalChange, totalPrevious),
            },
          },
          {
            heading: '減成本建議',
            bullets: [
              ...increase.slice(0, 5).map(
                (row) =>
                  `檢視「${row.account_code} ${row.account_name}」：本期增加 HK$${money(row.change)}（${pct(row.change, row.previous_cents)}），優先查找可壓縮空間。`,
              ),
              ...decrease.slice(0, 5).map(
                (row) =>
                  `「${row.account_code} ${row.account_name}」本期減少 HK$${money(Math.abs(row.change))}，可鞏固現有做法。`,
              ),
              '比較每項費用佔收入比例，優先處理佔比高且持續上升嘅科目。',
            ].slice(0, 8),
          },
        ],
        notes: [
          '費用變動 = 本期費用 − 上期費用（只計已過帳分錄，排除年結分錄）。',
          '此報告只涵蓋費用科目；銷貨成本（5000）請參考盈利能力分析。',
        ],
      };
    }

    case 'profitability': {
      const pl = profitAndLoss(db, { from, to });
      const cogsRows = pl.expenses.filter((row) =>
        row.account_code.startsWith('5'),
      );
      const otherExpenses = pl.expenses.filter(
        (row) => !row.account_code.startsWith('5'),
      );
      const revenueTotal = pl.totalIncomeCents;
      const cogsTotal = cogsRows.reduce((s, row) => s + row.amount_cents, 0);
      const grossProfit = revenueTotal - cogsTotal;
      const cogsRatio = revenueTotal > 0 ? cogsTotal / revenueTotal : 0;
      const ranked = [...pl.income]
        .map((row) => ({
          ...row,
          grossProfit: Math.round(row.amount_cents * (1 - cogsRatio)),
        }))
        .sort((a, b) => b.amount_cents - a.amount_cents);
      return {
        ...base,
        sections: [
          {
            heading: '盈利摘要',
            description:
              '毛利 = 營業收入 − 銷貨成本（5000）；各收入科目毛利按收入比例分攤銷貨成本（估算）。',
            kpis: [
              { label: '營業收入', value: `HK$ ${money(revenueTotal)}` },
              { label: '銷貨成本', value: `HK$ ${money(cogsTotal)}` },
              { label: '毛利', value: `HK$ ${money(grossProfit)}` },
              { label: '毛利率', value: pct(grossProfit, revenueTotal) },
            ],
          },
          {
            heading: '收入科目盈利能力排行',
            columns: [
              { key: 'rank', label: '#', width: '5%' },
              { key: 'code', label: '科目', width: '9%' },
              { key: 'name', label: '名稱' },
              { key: 'revenue', label: '收入', align: 'right' },
              { key: 'share', label: '收入佔比', align: 'right' },
              { key: 'gp', label: '估算毛利', align: 'right' },
            ],
            rows: ranked.map((row, index) => ({
              rank: String(index + 1),
              code: row.account_code,
              name: row.account_name,
              revenue: money(row.amount_cents),
              share: pct(row.amount_cents, revenueTotal),
              gp: money(row.grossProfit),
            })),
            totals: {
              rank: '合計',
              code: '',
              name: '',
              revenue: money(revenueTotal),
              share: '100.0%',
              gp: money(grossProfit),
            },
          },
          {
            heading: '銷貨成本明細',
            columns: [
              { key: 'code', label: '科目', width: '12%' },
              { key: 'name', label: '名稱' },
              { key: 'amount', label: '金額', align: 'right' },
            ],
            rows: cogsRows.map((row) => ({
              code: row.account_code,
              name: row.account_name,
              amount: money(row.amount_cents),
            })),
            totals: { code: '合計', name: '', amount: money(cogsTotal) },
          },
          {
            heading: '其他費用',
            description: `其他營運費用合計 HK$${money(otherExpenses.reduce((s, r) => s + r.amount_cents, 0))}；淨利 = 毛利 − 其他費用 = HK$${money(pl.netProfitCents)}。`,
            columns: [
              { key: 'code', label: '科目', width: '12%' },
              { key: 'name', label: '名稱' },
              { key: 'amount', label: '金額', align: 'right' },
            ],
            rows: otherExpenses.map((row) => ({
              code: row.account_code,
              name: row.account_name,
              amount: money(row.amount_cents),
            })),
          },
        ],
        notes: [
          '收入及成本以本期已過帳分錄計算。',
          '每個產品線精確毛利需配合存貨／項目成本模組（Pack A）。',
        ],
      };
    }

    case 'automation-efficiency': {
      const count = (sql: string, ...params: Array<string | number>): number => {
        const row = db.prepare(sql).get(...params) as
          | { total: number | null }
          | undefined;
        return row?.total ?? 0;
      };
      const postedEntries = count(
        `SELECT COUNT(*) AS total FROM journal_entries
         WHERE status = 'posted' AND entry_date >= ? AND entry_date < ?`,
        from,
        range.endExclusive,
      );
      const voidEntries = count(
        `SELECT COUNT(*) AS total FROM journal_entries
         WHERE status = 'void' AND entry_date >= ? AND entry_date < ?`,
        from,
        range.endExclusive,
      );
      const quotations = count(
        `SELECT COUNT(*) AS total FROM quotations
         WHERE issue_date >= ? AND issue_date < ?`,
        from,
        range.endExclusive,
      );
      const invoices = count(
        `SELECT COUNT(*) AS total FROM invoices
         WHERE status <> 'void' AND issue_date >= ? AND issue_date < ?`,
        from,
        range.endExclusive,
      );
      const payments = count(
        `SELECT COUNT(*) AS total FROM payments
         WHERE status = 'confirmed' AND payment_date >= ? AND payment_date < ?`,
        from,
        range.endExclusive,
      );
      const documents = count(
        `SELECT COUNT(*) AS total FROM documents
         WHERE substr(created_at, 1, 7) = ?`,
        period,
      );
      const pdfDocuments = count(
        `SELECT COUNT(*) AS total FROM documents
         WHERE doc_type LIKE '%pdf%' AND substr(created_at, 1, 7) = ?`,
        period,
      );
      const auditEvents = count(
        `SELECT COUNT(*) AS total FROM audit_log
         WHERE substr(created_at, 1, 7) = ?`,
        period,
      );
      const installmentPlans = count(
        `SELECT COUNT(*) AS total FROM installment_plans`,
      );
      return {
        ...base,
        sections: [
          {
            heading: '自動化效率指標',
            description: '統計期內經系統自動化處理嘅文件、分錄、PDF 及審計事件。',
            kpis: [
              { label: '已過帳分錄', value: String(postedEntries) },
              { label: '本期單據', value: String(invoices + quotations) },
              { label: 'PDF 產出', value: String(pdfDocuments) },
              { label: '審計事件', value: String(auditEvents) },
            ],
            columns: [
              { key: 'metric', label: '指標' },
              { key: 'value', label: '數量', align: 'right', width: '18%' },
              { key: 'note', label: '說明', width: '40%' },
            ],
            rows: [
              { metric: '已過帳分錄', value: String(postedEntries), note: 'posted journal entries' },
              { metric: '已作廢分錄', value: String(voidEntries), note: 'void (reverse entry)' },
              { metric: '報價單', value: String(quotations), note: 'quotations issued in period' },
              { metric: '發票', value: String(invoices), note: 'non-void invoices issued in period' },
              { metric: '已確認收支', value: String(payments), note: 'confirmed payments in period' },
              { metric: '上載／產生文件', value: String(documents), note: 'documents created in period' },
              { metric: 'PDF 文件', value: String(pdfDocuments), note: 'documents with doc_type containing pdf' },
              { metric: '分期付款計劃', value: String(installmentPlans), note: 'installment plans configured' },
              { metric: '本期審計事件', value: String(auditEvents), note: 'audit_log rows' },
            ],
          },
          {
            heading: '效率提示',
            bullets: [
              '每張報價／發票可一鍵產生 PDF 並以 sha256 存證，減少人手整理時間。',
              '分期付款計劃會自動顯示於報價單及發票 PDF，減少來回確認。',
              '定期檢視作廢分錄數量，如比例偏高應檢查前端輸入或批核流程。',
            ],
          },
        ],
        notes: ['資料範圍：分錄及單據按日期；文件及審計事件按建立月份。'],
      };
    }

    case 'company-workflow': {
      const closing = getMonthClosing(db, period);
      const closings = listMonthClosings(db).slice(0, 12);
      const journal = generalJournal(db, { month: period });
      const drafts = journal.entries.filter((entry) => entry.status === 'draft').length;
      const auditSummary = latestAuditSummary(db, from, to);
      const recent = listAuditLog(db, { limit: 10 });
      const count = (sql: string, ...params: Array<string | number>): number => {
        const row = db.prepare(sql).get(...params) as
          | { total: number | null }
          | undefined;
        return row?.total ?? 0;
      };
      const installments = count('SELECT COUNT(*) AS total FROM installment_plans');
      return {
        ...base,
        sections: [
          {
            heading: '流程摘要',
            kpis: [
              { label: '公司編號', value: company.company_no ?? '-' },
              { label: '月結狀態', value: closing ? closing.status : 'open' },
              { label: '本期分錄', value: String(journal.entries.length) },
              { label: '本期審計事件', value: String(auditSummary.reduce((s, a) => s + a.count, 0)) },
            ],
            paragraphs: [
              '標準服務流程：報價（QUOTE）→ 客戶接受 → 發票（INVOICE，Dr 應收／Cr 收入）→ 收款（RECEIPT，Dr 現金或銀行／Cr 應收）→ 月結對帳單（STATEMENT）→ 月結鎖定。每筆正式分錄均借貸平衡並寫入審計日誌。',
            ],
            bullets: [
              `未過帳草稿分錄：${drafts} 筆`,
              `已設定分期付款計劃：${installments} 個`,
              `強積金／薪金／租金等費用科目按標準科目表管理；所有單據 PDF 會記錄 sha256。`,
              '月結鎖定後，該月份不可再新增分錄（除非先解除鎖定）。',
            ],
          },
          {
            heading: '公司資料',
            columns: [
              { key: 'item', label: '項目' },
              { key: 'value', label: '內容' },
            ],
            rows: [
              { item: '公司名稱', value: company.legal_name },
              { item: '公司代碼', value: company.code },
              { item: '商業登記 BR', value: company.br_number ?? '-' },
              { item: '地址', value: company.address ?? '-' },
              { item: '電話', value: company.phone ?? '-' },
              { item: '財政年度起始月', value: String(company.fiscal_year_start_month) },
              { item: '銀行資料', value: company.bank_name ? `${company.bank_name} ${company.bank_account_number ?? ''}`.trim() : '未設定' },
            ],
          },
          {
            heading: '月結期間',
            columns: [
              { key: 'period', label: '期間', width: '16%' },
              { key: 'status', label: '狀態', width: '16%' },
              { key: 'closedAt', label: '鎖定時間' },
            ],
            rows: closings.map((row) => ({
              period: row.year_month,
              status: row.status,
              closedAt: row.closed_at ?? '-',
            })),
          },
          {
            heading: '本期審計摘要（按動作）',
            columns: [
              { key: 'action', label: '動作 Action' },
              { key: 'count', label: '次數', align: 'right', width: '18%' },
            ],
            rows: auditSummary.map((row) => ({
              action: row.action,
              count: String(row.count),
            })),
          },
          {
            heading: '最近審計紀錄',
            columns: [
              { key: 'createdAt', label: '時間', width: '28%' },
              { key: 'action', label: '動作', width: '26%' },
              { key: 'entity', label: '對象' },
            ],
            rows: recent.map((row) => ({
              createdAt: row.created_at,
              action: row.action,
              entity: `${row.entity_type ?? '-'}${row.entity_id ? ` · ${row.entity_id}` : ''}`,
            })),
          },
        ],
        notes: ['審計日誌只可新增不可刪改；本報告讀取 audit_log 摘要。'],
      };
    }
  }
}

function sectionHtml(section: ReportPdfSection): string {
  const kpis = section.kpis?.length
    ? `<div class="kpis">${section.kpis
        .map(
          (kpi) =>
            `<div class="kpi"><div class="k-label">${escapeHtml(kpi.label)}</div><div class="k-value">${escapeHtml(kpi.value)}</div></div>`,
        )
        .join('')}</div>`
    : '';
  const paragraphs = section.paragraphs?.length
    ? section.paragraphs
        .map((p) => `<div class="prewrap">${escapeHtml(p)}</div>`)
        .join('')
    : '';
  const table =
    section.columns?.length
      ? `<table class="grid">
      <thead><tr>${section.columns
        .map(
          (col) =>
            `<th${col.align === 'right' ? ' class="num"' : ''}${col.width ? ` style="width:${escapeHtml(col.width)}"` : ''}>${escapeHtml(col.label)}</th>`,
        )
        .join('')}</tr></thead>
      <tbody>${
        section.rows?.length
          ? section.rows
              .map(
                (row) =>
                  `<tr>${section.columns!
                    .map(
                      (col) =>
                        `<td${col.align === 'right' ? ' class="num"' : ''}>${escapeHtml(row[col.key] ?? '')}</td>`,
                    )
                    .join('')}</tr>`,
              )
              .join('')
          : `<tr><td colspan="${section.columns.length}" class="muted">無資料 / No data</td></tr>`
      }</tbody>
      ${
        section.totals
          ? `<tfoot><tr>${section.columns
              .map(
                (col) =>
                  `<th${col.align === 'right' ? ' class="num"' : ''}>${escapeHtml(section.totals![col.key] ?? '')}</th>`,
              )
              .join('')}</tr></tfoot>`
          : ''
      }
    </table>`
      : '';
  const bullets = section.bullets?.length
    ? `<ul class="plain">${section.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('')}</ul>`
    : '';
  return `<div class="section">
    <h3>${escapeHtml(section.heading)}</h3>
    ${section.description ? `<div class="hint">${escapeHtml(section.description)}</div>` : ''}
    ${kpis}${paragraphs}${table}${bullets}
  </div>`;
}

export function renderReportPdfHtml(
  view: ReportPdfView,
  company: CompanyRow,
): string {
  const initials = (company.code || 'TC').slice(0, 2).toUpperCase();
  const companyMeta = [
    company.br_number ? `BR ${company.br_number}` : null,
    company.address,
    company.phone,
    company.email,
  ]
    .filter(Boolean)
    .map((value) => escapeHtml(value))
    .join(' &nbsp;·&nbsp; ');
  return `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(view.title)} ${escapeHtml(view.period)}</title>
  <style>
    @page { size: A4; margin: 15mm 13mm 18mm 13mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0; color: #1f2933;
      font-family: "PingFang HK","Hiragino Sans GB","Arial Unicode MS",sans-serif;
      font-size: 11pt; line-height: 1.45;
      -webkit-print-color-adjust: exact; print-color-adjust: exact;
    }
    .doc-header {
      display: flex; justify-content: space-between; align-items: flex-start;
      gap: 20px; padding-bottom: 10px; border-bottom: 2px solid #0f2f3f;
    }
    .company-block { display: flex; gap: 10px; align-items: flex-start; }
    .logo {
      width: 46px; height: 46px; border-radius: 10px; background: #0f2f3f;
      color: #fff; display: flex; align-items: center; justify-content: center;
      font-size: 16pt; font-weight: 700; flex: 0 0 auto;
    }
    .company-name { font-size: 17pt; font-weight: 700; line-height: 1.15; }
    .company-meta { margin-top: 3px; color: #52606d; font-size: 9.5pt; }
    .doc-title { text-align: right; min-width: 200px; }
    .doc-kind { font-size: 17pt; font-weight: 800; color: #0f2f3f; }
    .doc-number { margin-top: 2px; font-size: 12pt; font-weight: 700; }
    .doc-status {
      display: inline-block; margin-top: 4px; padding: 2px 8px; border-radius: 999px;
      background: #e8f1f5; color: #0f2f3f; font-size: 9pt; font-weight: 700;
    }
    .section { margin-top: 14px; page-break-inside: avoid; }
    .section h3 { margin: 0 0 4px; font-size: 11.5pt; color: #0f2f3f; }
    .hint { color: #52606d; font-size: 9.5pt; margin-bottom: 4px; }
    .kpis { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0 4px; }
    .kpi {
      flex: 1 1 135px; border: 1px solid #d9e2ec; border-radius: 8px;
      padding: 8px 10px; background: #f8fafc;
    }
    .kpi .k-label { font-size: 8.5pt; color: #6b7280; }
    .kpi .k-value { font-size: 13pt; font-weight: 800; color: #0f2f3f; margin-top: 2px; }
    .prewrap { white-space: pre-wrap; font-size: 10pt; color: #3e4c59; margin: 4px 0; }
    table.grid { width: 100%; border-collapse: collapse; margin-top: 6px; }
    table.grid thead { background: #0f2f3f; color: #fff; }
    table.grid th { padding: 6px; text-align: left; font-size: 9.5pt; font-weight: 600; }
    table.grid td { padding: 5px 6px; border-bottom: 1px solid #e5e7eb; font-size: 10pt; vertical-align: top; }
    table.grid tbody tr:nth-child(even) { background: #f8fafc; }
    table.grid tfoot th { border-top: 2px solid #0f2f3f; padding: 6px; font-weight: 700; }
    .num { text-align: right; white-space: nowrap; }
    .muted { color: #6b7280; }
    ul.plain { margin: 4px 0 0 16px; padding: 0; }
    ul.plain li { margin: 2px 0; }
    .notes {
      margin-top: 14px; padding: 8px 10px; background: #f8fafc;
      border-left: 3px solid #0f2f3f; page-break-inside: avoid;
    }
    .notes .section-title {
      font-size: 8.5pt; font-weight: 700; color: #6b7280;
      text-transform: uppercase; letter-spacing: 0.8pt; margin-bottom: 3px;
    }
    .footer {
      margin-top: 22px; padding-top: 6px; border-top: 1px solid #e5e7eb;
      color: #9aa5b1; font-size: 8.5pt; text-align: center;
    }
  </style>
</head>
<body>
  <header class="doc-header">
    <div class="company-block">
      <div class="logo">${escapeHtml(initials)}</div>
      <div>
        <div class="company-name">${escapeHtml(company.legal_name)}</div>
        <div class="company-meta">${companyMeta}</div>
      </div>
    </div>
    <div class="doc-title">
      <div class="doc-kind">${escapeHtml(view.title)}</div>
      <div class="doc-number">期間 ${escapeHtml(view.period)}</div>
      <div class="doc-status">${escapeHtml(view.subtitle)}</div>
    </div>
  </header>
  ${view.sections.map(sectionHtml).join('')}
  ${
    view.notes?.length
      ? `<section class="notes"><div class="section-title">備註 / Notes</div><ul class="plain">${view.notes
          .map((note) => `<li>${escapeHtml(note)}</li>`)
          .join('')}</ul></section>`
      : ''
  }
  <footer class="footer">
    政行助手 · ${escapeHtml(view.title)} · ${escapeHtml(view.period)}
    &nbsp;·&nbsp; 產生時間 ${escapeHtml(view.generatedAt)}
  </footer>
</body>
</html>`;
}

export async function renderReportPdf(
  context: PdfContext,
  input: { type: ReportPdfType; period?: string },
  outputPath?: string,
): Promise<PdfArtifact & { type: ReportPdfType; period: string }> {
  if (!(REPORT_PDF_TYPES as readonly string[]).includes(input.type)) {
    throw new Error(
      `Unsupported report type: ${input.type}. Available: ${REPORT_PDF_TYPES.join(', ')}`,
    );
  }
  const period = input.period ?? todayISO().slice(0, 7);
  const view = buildReportPdfView(
    context.db,
    context.company,
    input.type,
    period,
  );
  const html = renderReportPdfHtml(view, context.company);
  const artifact = await writeArtifact({
    context,
    docType: 'report_pdf',
    entityType: 'report',
    entityId: `${context.company.code}:${input.type}:${period}`,
    filenameBase: `${context.company.code}-report-${input.type}-${period}`,
    subdirectory: path.join('reports', period),
    html,
    data: {
      ...view,
      reportType: view.type,
      type: 'report',
      company: context.company,
    },
    outputPath,
  });
  return { ...artifact, type: input.type, period };
}
