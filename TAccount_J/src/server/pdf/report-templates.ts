/**
 * T0 營商智庫報告模板（純函數：輸入 view-model → ReportView）
 * 與 DB 查詢分離，方便 smoke test 無 Postgres 下驗證全部 7 款報告模板。
 */
import {
  formatDateDisplay,
  formatMoney,
  type PdfCompanyView,
  type ReportView,
} from "@/server/pdf/html";

export const REPORT_TYPES = [
  "journal-logic",
  "asset-classification",
  "ad-spend",
  "cost-reduction",
  "profitability",
  "automation-efficiency",
  "company-workflow",
] as const;

export type ReportType = (typeof REPORT_TYPES)[number];

export const REPORT_META: Record<ReportType, { title: string; subtitle: string; ecst: string }> = {
  "journal-logic": {
    title: "會計入帳邏輯",
    subtitle: "營商智庫 · Journal entry logic",
    ecst: "#88 營商智庫：會計入帳邏輯",
  },
  "asset-classification": {
    title: "有形資產與無形資產",
    subtitle: "營商智庫 · Asset classification",
    ecst: "#98 營商智庫：有形資產與無形資產",
  },
  "ad-spend": {
    title: "廣告費報告",
    subtitle: "究竟今次 FB／IG 廣告使咗幾多錢？",
    ecst: "#20 究竟今次 FB／IG 廣告使咗幾多錢？",
  },
  "cost-reduction": {
    title: "成本控制分析",
    subtitle: "點樣減低成本？",
    ecst: "#3 點樣減低成本？",
  },
  profitability: {
    title: "盈利能力分析",
    subtitle: "最賺錢的生意是甚麼？",
    ecst: "#35 最賺錢的生意是甚麼？",
  },
  "automation-efficiency": {
    title: "AI 商業應用及 ERP 效率提升",
    subtitle: "Automation efficiency",
    ecst: "#109 AI 商業應用及 ERP 效率提升",
  },
  "company-workflow": {
    title: "中大型公司服務流程",
    subtitle: "流程／設定／審計摘要",
    ecst: "#4 中大型公司服務流程",
  },
};

// ---------- 共用小工具 ----------

function pct(numerator: number, denominator: number): string {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) {
    return "0.0%";
  }
  return `${((numerator / denominator) * 100).toFixed(1)}%`;
}

function num(value: string | number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function accountKind(code: string): { kind: string; normal: string } {
  switch (code.slice(0, 1)) {
    case "1":
      return { kind: "資產", normal: "借" };
    case "2":
      return { kind: "負債", normal: "貸" };
    case "3":
      return { kind: "資本", normal: "貸" };
    case "4":
      return { kind: "收入", normal: "貸" };
    case "5":
      return { kind: "銷貨成本", normal: "借" };
    case "6":
      return { kind: "費用", normal: "借" };
    default:
      return { kind: "其他", normal: "借" };
  }
}

function explainEntry(lines: {
  accountCode: string;
  accountName: string;
  debit: string;
  credit: string;
}[]): string {
  const parts: string[] = [];
  for (const l of lines) {
    const { kind, normal } = accountKind(l.accountCode);
    const amt = num(l.debit) > 0 ? l.debit : l.credit;
    const isDebit = num(l.debit) > 0;
    const direction = isDebit ? "借方 Dr" : "貸方 Cr";
    const effect =
      (kind === "資產" || kind === "費用" || kind === "銷貨成本") === isDebit
        ? "增加"
        : "減少";
    parts.push(
      `${direction} ${l.accountCode} ${l.accountName}（${kind}，正常餘額在${normal}方）HK$${formatMoney(amt)} → ${kind}${effect}`,
    );
  }
  return parts.join("；") + "。";
}

// ---------- 1. journal-logic (#88) ----------

export type JournalLogicInput = {
  company: PdfCompanyView;
  period: string;
  generatedAt: string;
  entries: {
    entryNo: number;
    entryDate: string;
    description: string;
    lines: { accountCode: string; accountName: string; debit: string; credit: string }[];
  }[];
  trialBalance: {
    rows: { code: string; name: string; debit: string; credit: string }[];
    totalDebit: string;
    totalCredit: string;
    balanced: boolean;
  };
};

export function buildJournalLogicView(input: JournalLogicInput): ReportView {
  const meta = REPORT_META["journal-logic"];
  const sample = input.entries.slice(0, 12);
  const sections: ReportView["sections"] = [
    {
      heading: "試算表影響（截至期末）",
      description:
        "每筆分錄必須 Σ 借方 = Σ 貸方；以下為截至期別之累計餘額，用於驗證入帳後帳目仍然平衡。",
      kpis: [
        { label: "本期分錄數", value: String(input.entries.length) },
        { label: "借方合計", value: `HK$ ${formatMoney(input.trialBalance.totalDebit)}` },
        { label: "貸方合計", value: `HK$ ${formatMoney(input.trialBalance.totalCredit)}` },
        { label: "借貸平衡", value: input.trialBalance.balanced ? "是" : "否" },
      ],
      columns: [
        { key: "code", label: "科目 Code", width: "12%" },
        { key: "name", label: "科目名稱" },
        { key: "debit", label: "借方 Dr", align: "right" },
        { key: "credit", label: "貸方 Cr", align: "right" },
      ],
      rows: input.trialBalance.rows.map((r) => ({
        code: r.code,
        name: r.name,
        debit: num(r.debit) ? formatMoney(r.debit) : "",
        credit: num(r.credit) ? formatMoney(r.credit) : "",
      })),
      totals: {
        code: "合計 Total",
        name: "",
        debit: formatMoney(input.trialBalance.totalDebit),
        credit: formatMoney(input.trialBalance.totalCredit),
      },
    },
  ];

  for (const entry of sample) {
    sections.push({
      heading: `分錄 #${entry.entryNo} · ${formatDateDisplay(entry.entryDate)} · ${entry.description}`,
      paragraphs: [explainEntry(entry.lines)],
      columns: [
        { key: "account", label: "科目 Account" },
        { key: "debit", label: "借方 Dr", align: "right" },
        { key: "credit", label: "貸方 Cr", align: "right" },
      ],
      rows: entry.lines.map((l) => ({
        account: `${l.accountCode} ${l.accountName}`,
        debit: num(l.debit) ? formatMoney(l.debit) : "",
        credit: num(l.credit) ? formatMoney(l.credit) : "",
      })),
    });
  }

  if (sample.length === 0) {
    sections.push({
      heading: "本期分錄",
      paragraphs: ["本期未有任何已過帳分錄，因此未能展示入帳示例。"],
    });
  }

  return {
    type: "journal-logic",
    title: meta.title,
    subtitle: meta.subtitle,
    period: input.period,
    company: input.company,
    generatedAt: input.generatedAt,
    sections,
    notes: [
      "資料來源：TAccount_J journal_entries / journal_lines（hash 鏈）及 account_period_balances 快照。",
      "教學重點：資產及費用增加記借方；負債、資本及收入增加記貸方。",
    ],
  };
}

// ---------- 2. asset-classification (#98) ----------

const INTANGIBLE_RE =
  /無形|專利|商標|版權|著作權|軟件|軟體|授權|特許|Intangible|Patent|Trademark|Copyright|Software|Licen[cs]e/i;

export function isIntangibleAsset(code: string, name: string): boolean {
  return code.startsWith("18") || INTANGIBLE_RE.test(name) || /^1801/.test(code);
}

export type AssetClassificationInput = {
  company: PdfCompanyView;
  period: string;
  generatedAt: string;
  assets: { code: string; name: string; balance: string }[];
};

export function buildAssetClassificationView(
  input: AssetClassificationInput,
): ReportView {
  const meta = REPORT_META["asset-classification"];
  const tangible: AssetClassificationInput["assets"] = [];
  const intangible: AssetClassificationInput["assets"] = [];
  for (const a of input.assets) {
    if (isIntangibleAsset(a.code, a.name)) intangible.push(a);
    else tangible.push(a);
  }
  const sum = (rows: AssetClassificationInput["assets"]) =>
    rows.reduce((s, r) => s + num(r.balance), 0);
  const tangibleTotal = sum(tangible);
  const intangibleTotal = sum(intangible);
  const total = tangibleTotal + intangibleTotal;

  const table = (rows: AssetClassificationInput["assets"]) => ({
    columns: [
      { key: "code", label: "科目 Code", width: "12%" },
      { key: "name", label: "科目名稱" },
      { key: "balance", label: "期末餘額 Balance", align: "right" as const },
    ],
    rows: rows.map((r) => ({
      code: r.code,
      name: r.name,
      balance: Object.is(num(r.balance), -0) ? "0.00" : formatMoney(r.balance),
    })),
  });

  return {
    type: "asset-classification",
    title: meta.title,
    subtitle: meta.subtitle,
    period: input.period,
    company: input.company,
    generatedAt: input.generatedAt,
    sections: [
      {
        heading: "資產分類摘要",
        description: "依期末結餘快照分類（借方為正）。1801 無形資產及名稱含專利／商標／版權／軟件授權等歸入無形資產。",
        kpis: [
          { label: "有形資產", value: `HK$ ${formatMoney(tangibleTotal.toFixed(2))}` },
          { label: "無形資產", value: `HK$ ${formatMoney(intangibleTotal.toFixed(2))}` },
          { label: "資產總額", value: `HK$ ${formatMoney(total.toFixed(2))}` },
          { label: "無形佔比", value: pct(intangibleTotal, total) },
        ],
      },
      {
        heading: "有形資產 / Tangible assets",
        description: "包括現金、銀行存款、應收帳款、存貨、設備（扣除累計折舊）等。",
        ...table(tangible),
        totals: {
          code: "合計",
          name: "",
          balance: formatMoney(tangibleTotal.toFixed(2)),
        },
      },
      {
        heading: "無形資產 / Intangible assets",
        description: "沒有實體形態但具經濟價值嘅資產（例如 1801 無形資產）。無形資產一般按可使用年期攤銷，有形固定資產則計提折舊。",
        ...table(intangible),
        totals: {
          code: "合計",
          name: "",
          balance: formatMoney(intangibleTotal.toFixed(2)),
        },
      },
    ],
    notes: [
      "分類規則：科目代碼 18xx 或名稱符合無形資產關鍵字 → 無形資產；其餘資產科目（包括累計折舊）→ 有形資產。",
      "累計折舊（1202）為資產抵減科目，正常餘額在貸方，故以負數顯示。",
    ],
  };
}

// ---------- 3. ad-spend (#20) ----------

export type AdSpendInput = {
  company: PdfCompanyView;
  period: string;
  generatedAt: string;
  account: { code: string; name: string } | null;
  adSpend: string;
  revenue: string;
  previousSpend?: string | null;
  entries: { entryNo: number; entryDate: string; description: string; amount: string }[];
};

export function buildAdSpendView(input: AdSpendInput): ReportView {
  const meta = REPORT_META["ad-spend"];
  const spend = num(input.adSpend);
  const revenue = num(input.revenue);
  const prev =
    input.previousSpend !== undefined && input.previousSpend !== null
      ? num(input.previousSpend)
      : null;
  const change = prev === null ? null : spend - prev;

  const kpis = [
    { label: "廣告費支出（6202）", value: `HK$ ${formatMoney(spend.toFixed(2))}` },
    { label: "佔營業收入", value: pct(spend, revenue) },
    { label: "相關分錄數", value: String(input.entries.length) },
  ];
  if (change !== null) {
    kpis.push({
      label: "較上期變動",
      value: `${change >= 0 ? "+" : "-"}HK$ ${formatMoney(Math.abs(change).toFixed(2))}${
        prev ? `（${pct(change, prev)}）` : ""
      }`,
    });
  }

  return {
    type: "ad-spend",
    title: meta.title,
    subtitle: meta.subtitle,
    period: input.period,
    company: input.company,
    generatedAt: input.generatedAt,
    sections: [
      {
        heading: "廣告費摘要",
        description: `科目 ${input.account?.code ?? "6202"} ${input.account?.name ?? "廣告費"} 於 ${input.period} 之借方淨額。`,
        kpis,
      },
      {
        heading: "廣告費明細",
        columns: [
          { key: "date", label: "日期 Date", width: "14%" },
          { key: "entryNo", label: "分錄 #", width: "10%" },
          { key: "description", label: "摘要" },
          { key: "amount", label: "金額 Amount", align: "right", width: "18%" },
        ],
        rows: input.entries.map((e) => ({
          date: formatDateDisplay(e.entryDate),
          entryNo: String(e.entryNo),
          description: e.description,
          amount: formatMoney(e.amount),
        })),
        totals: {
          date: "合計 Total",
          entryNo: "",
          description: "",
          amount: formatMoney(spend.toFixed(2)),
        },
      },
      {
        heading: "廣告費佔收入比例",
        columns: [
          { key: "item", label: "項目" },
          { key: "amount", label: "金額 HK$", align: "right" },
        ],
        rows: [
          { item: "營業收入 Revenue", amount: formatMoney(revenue.toFixed(2)) },
          { item: "廣告費 Ad spend (6202)", amount: formatMoney(spend.toFixed(2)) },
          { item: "廣告費佔收入", amount: pct(spend, revenue) },
        ],
      },
    ],
    notes: [
      "廣告費（6202）以期間異動計算：期末快照 − 期初快照（借方為正）。",
      "若公司科目表未有 6202，報告會顯示零並提示先建立科目。",
    ],
  };
}

// ---------- 4. cost-reduction (#3) ----------

export type CostReductionRow = {
  code: string;
  name: string;
  current: string;
  previous: string;
};

export type CostReductionInput = {
  company: PdfCompanyView;
  period: string;
  generatedAt: string;
  rows: CostReductionRow[];
};

export function buildCostReductionView(input: CostReductionInput): ReportView {
  const meta = REPORT_META["cost-reduction"];
  const computed = input.rows
    .map((r) => {
      const cur = num(r.current);
      const prev = num(r.previous);
      const change = cur - prev;
      return { ...r, cur, prev, change };
    })
    .sort((a, b) => b.cur - a.cur);
  const totalCurrent = computed.reduce((s, r) => s + r.cur, 0);
  const totalPrevious = computed.reduce((s, r) => s + r.prev, 0);
  const totalChange = totalCurrent - totalPrevious;
  const increase = computed.filter((r) => r.change > 0);
  const decrease = computed.filter((r) => r.change < 0);

  return {
    type: "cost-reduction",
    title: meta.title,
    subtitle: meta.subtitle,
    period: input.period,
    company: input.company,
    generatedAt: input.generatedAt,
    sections: [
      {
        heading: "費用變動摘要",
        description: "本期費用與上一期比較（費用類科目 6xxx，借方為正）。",
        kpis: [
          { label: "本期費用總額", value: `HK$ ${formatMoney(totalCurrent.toFixed(2))}` },
          { label: "上期費用總額", value: `HK$ ${formatMoney(totalPrevious.toFixed(2))}` },
          {
            label: "變動",
            value: `${totalChange >= 0 ? "+" : "-"}HK$ ${formatMoney(Math.abs(totalChange).toFixed(2))}`,
          },
          { label: "變動率", value: pct(totalChange, totalPrevious) },
        ],
      },
      {
        heading: "費用科目明細（按本期金額排序）",
        columns: [
          { key: "code", label: "科目", width: "10%" },
          { key: "name", label: "名稱" },
          { key: "current", label: "本期", align: "right" },
          { key: "previous", label: "上期", align: "right" },
          { key: "change", label: "變動", align: "right" },
          { key: "pct", label: "變動 %", align: "right" },
        ],
        rows: computed.map((r) => ({
          code: r.code,
          name: r.name,
          current: formatMoney(r.cur.toFixed(2)),
          previous: formatMoney(r.prev.toFixed(2)),
          change: `${r.change >= 0 ? "+" : "-"}${formatMoney(Math.abs(r.change).toFixed(2))}`,
          pct: r.prev === 0 ? (r.cur === 0 ? "0.0%" : "新增") : pct(r.change, r.prev),
        })),
        totals: {
          code: "合計",
          name: "",
          current: formatMoney(totalCurrent.toFixed(2)),
          previous: formatMoney(totalPrevious.toFixed(2)),
          change: `${totalChange >= 0 ? "+" : "-"}${formatMoney(Math.abs(totalChange).toFixed(2))}`,
          pct: pct(totalChange, totalPrevious),
        },
      },
      {
        heading: "減成本建議",
        bullets: [
          ...increase.slice(0, 5).map(
            (r) =>
              `檢視「${r.code} ${r.name}」：本期增加 HK$${formatMoney(r.change.toFixed(2))}（${pct(r.change, r.prev)}），優先查找可壓縮空間。`,
          ),
          ...decrease.slice(0, 5).map(
            (r) =>
              `「${r.code} ${r.name}」本期減少 HK$${formatMoney(Math.abs(r.change).toFixed(2))}，可鞏固現有做法。`,
          ),
          "比較每項費用佔收入比例，優先處理佔比高且持續上升嘅科目。",
        ].slice(0, 8),
      },
    ],
    notes: [
      "費用變動 = 本期異動 − 上期異動，數據來自 account_period_balances 快照。",
      "此報告只涵蓋費用科目（6xxx）；銷貨成本（5xxx）請參考盈利能力分析。",
    ],
  };
}

// ---------- 5. profitability (#35) ----------

export type ProfitabilityInput = {
  company: PdfCompanyView;
  period: string;
  generatedAt: string;
  rows: { code: string; name: string; revenue: string }[];
  cogsRows: { code: string; name: string; amount: string }[];
};

export function buildProfitabilityView(input: ProfitabilityInput): ReportView {
  const meta = REPORT_META.profitability;
  const revenueTotal = input.rows.reduce((s, r) => s + num(r.revenue), 0);
  const cogsTotal = input.cogsRows.reduce((s, r) => s + num(r.amount), 0);
  const grossProfit = revenueTotal - cogsTotal;
  const cogsRatio = revenueTotal > 0 ? cogsTotal / revenueTotal : 0;

  const ranked = [...input.rows]
    .map((r) => {
      const rev = num(r.revenue);
      const allocatedCogs = rev * cogsRatio;
      return {
        ...r,
        rev,
        allocatedCogs,
        grossProfit: rev - allocatedCogs,
      };
    })
    .sort((a, b) => b.rev - a.rev);

  return {
    type: "profitability",
    title: meta.title,
    subtitle: meta.subtitle,
    period: input.period,
    company: input.company,
    generatedAt: input.generatedAt,
    sections: [
      {
        heading: "盈利摘要",
        description:
          "毛利 = 營業收入 − 銷貨成本；各收入科目毛利按收入比例分攤銷貨成本（估算）。",
        kpis: [
          { label: "營業收入", value: `HK$ ${formatMoney(revenueTotal.toFixed(2))}` },
          { label: "銷貨成本", value: `HK$ ${formatMoney(cogsTotal.toFixed(2))}` },
          { label: "毛利", value: `HK$ ${formatMoney(grossProfit.toFixed(2))}` },
          { label: "毛利率", value: pct(grossProfit, revenueTotal) },
        ],
      },
      {
        heading: "收入科目盈利能力排行",
        columns: [
          { key: "rank", label: "#", width: "5%" },
          { key: "code", label: "科目", width: "9%" },
          { key: "name", label: "名稱" },
          { key: "revenue", label: "收入", align: "right" },
          { key: "share", label: "收入佔比", align: "right" },
          { key: "gp", label: "估算毛利", align: "right" },
        ],
        rows: ranked.map((r, index) => ({
          rank: String(index + 1),
          code: r.code,
          name: r.name,
          revenue: formatMoney(r.rev.toFixed(2)),
          share: pct(r.rev, revenueTotal),
          gp: formatMoney(r.grossProfit.toFixed(2)),
        })),
        totals: {
          rank: "合計",
          code: "",
          name: "",
          revenue: formatMoney(revenueTotal.toFixed(2)),
          share: "100.0%",
          gp: formatMoney(grossProfit.toFixed(2)),
        },
      },
      {
        heading: "銷貨成本明細",
        columns: [
          { key: "code", label: "科目", width: "12%" },
          { key: "name", label: "名稱" },
          { key: "amount", label: "金額", align: "right" },
        ],
        rows: input.cogsRows.map((r) => ({
          code: r.code,
          name: r.name,
          amount: formatMoney(num(r.amount).toFixed(2)),
        })),
        totals: {
          code: "合計",
          name: "",
          amount: formatMoney(cogsTotal.toFixed(2)),
        },
      },
    ],
    notes: [
      "收入及銷貨成本均以本期異動計算（快照差額）。",
      "如要精確計算每個產品線毛利，需配合存貨／項目成本模組（Pack A）。",
    ],
  };
}

// ---------- 6. automation-efficiency (#109) ----------

export type AutomationStats = {
  journalEntries: number;
  postedEntries: number;
  voidEntries: number;
  integrationDocuments: number;
  tradeDocuments: number;
  tradeDocumentPdfs: number;
  reportPdfs: number;
  auditEvents: number;
  activeUsers: number;
};

export type AutomationEfficiencyInput = {
  company: PdfCompanyView;
  period: string;
  generatedAt: string;
  stats: AutomationStats;
};

export function buildAutomationEfficiencyView(
  input: AutomationEfficiencyInput,
): ReportView {
  const meta = REPORT_META["automation-efficiency"];
  const s = input.stats;
  const rows = [
    { metric: "本期分錄總數", value: String(s.journalEntries), note: "已入帳 + 已作廢" },
    { metric: "已過帳分錄", value: String(s.postedEntries), note: "POSTED" },
    { metric: "已作廢分錄", value: String(s.voidEntries), note: "VOID（反向回沖）" },
    { metric: "整合上載文件", value: String(s.integrationDocuments), note: "IntegrationDocument" },
    { metric: "貿易文件（報價／發票／收據／月結）", value: String(s.tradeDocuments), note: "TradeDocument" },
    { metric: "已產生 PDF 之貿易文件", value: String(s.tradeDocumentPdfs), note: "有 sha256 記錄" },
    { metric: "本期產出報告 PDF", value: String(s.reportPdfs), note: "REPORT_PDF_GENERATE" },
    { metric: "本期審計事件", value: String(s.auditEvents), note: "AuditLog" },
    { metric: "活躍成員", value: String(s.activeUsers), note: "公司成員數" },
  ];
  return {
    type: "automation-efficiency",
    title: meta.title,
    subtitle: meta.subtitle,
    period: input.period,
    company: input.company,
    generatedAt: input.generatedAt,
    sections: [
      {
        heading: "自動化效率指標",
        description: "統計期內經系統自動化處理嘅文件、分錄、PDF 及審計事件。",
        kpis: [
          { label: "分錄數", value: String(s.journalEntries) },
          { label: "貿易文件", value: String(s.tradeDocuments) },
          { label: "PDF 產出", value: String(s.tradeDocumentPdfs + s.reportPdfs) },
          { label: "審計事件", value: String(s.auditEvents) },
        ],
        columns: [
          { key: "metric", label: "指標" },
          { key: "value", label: "數量", align: "right", width: "18%" },
          { key: "note", label: "說明", width: "38%" },
        ],
        rows,
      },
      {
        heading: "效率提示",
        bullets: [
          "每張貿易文件一經發出即自動產生 PDF 並以 sha256 存證，減少人手整理時間。",
          "整合文件與分錄來源以 sourceEntryId 對應，重送唔會重複入帳。",
          "定期檢視作廢分錄數量，如比例偏高應檢查前端輸入或批核流程。",
        ],
      },
    ],
    notes: ["資料範圍：分錄按 entryDate；文件按 createdAt 所屬月份。"],
  };
}

// ---------- 7. company-workflow (#4) ----------

export type CompanyWorkflowInput = {
  company: PdfCompanyView;
  period: string;
  generatedAt: string;
  users: { name: string; email: string; role: string; isFrozen: boolean }[];
  locks: { period: string; note: string | null; lockedAt: string }[];
  approvals: { pending: number; approved: number; rejected: number };
  auditByAction: { action: string; count: number }[];
  recentAudit: { createdAt: string; action: string; entity: string; userName: string }[];
};

export function buildCompanyWorkflowView(
  input: CompanyWorkflowInput,
): ReportView {
  const meta = REPORT_META["company-workflow"];
  const roleCounts = new Map<string, number>();
  for (const u of input.users) {
    roleCounts.set(u.role, (roleCounts.get(u.role) ?? 0) + 1);
  }
  return {
    type: "company-workflow",
    title: meta.title,
    subtitle: meta.subtitle,
    period: input.period,
    company: input.company,
    generatedAt: input.generatedAt,
    sections: [
      {
        heading: "流程摘要",
        kpis: [
          { label: "公司成員", value: String(input.users.length) },
          { label: "已鎖期間", value: String(input.locks.length) },
          {
            label: "待批核分錄",
            value: String(input.approvals.pending),
          },
          {
            label: "本期審計事件",
            value: String(input.auditByAction.reduce((s, a) => s + a.count, 0)),
          },
        ],
        paragraphs: [
          "標準服務流程：報價（QUOTE）→ 客戶接受 → 發票（INVOICE，Dr 應收／Cr 收入）→ 收款（RECEIPT，Dr 現金或銀行／Cr 應收）→ 月結對帳單（STATEMENT）→ 期間鎖定。所有正式分錄均經 postEntry() 入 hash 鏈。",
        ],
        bullets: [
          `角色分佈：${[...roleCounts.entries()].map(([r, c]) => `${r} × ${c}`).join("、") || "無"}`,
          "ADMIN／OWNER 方可作廢文件或分錄；作廢以反向分錄回沖，不改歷史。",
          "月結鎖定期間後，新分錄會被拒絕（PERIOD_CLOSED）。",
        ],
      },
      {
        heading: "成員與角色",
        columns: [
          { key: "name", label: "姓名" },
          { key: "email", label: "電郵" },
          { key: "role", label: "角色", width: "14%" },
          { key: "status", label: "狀態", width: "12%" },
        ],
        rows: input.users.map((u) => ({
          name: u.name || "-",
          email: u.email,
          role: u.role,
          status: u.isFrozen ? "已凍結" : "正常",
        })),
      },
      {
        heading: "期間鎖定",
        columns: [
          { key: "period", label: "期間", width: "14%" },
          { key: "note", label: "備註" },
          { key: "lockedAt", label: "鎖定時間", width: "24%" },
        ],
        rows: input.locks.map((l) => ({
          period: l.period,
          note: l.note ?? "",
          lockedAt: formatDateDisplay(l.lockedAt),
        })),
      },
      {
        heading: "批核狀態",
        columns: [
          { key: "status", label: "狀態" },
          { key: "count", label: "數量", align: "right" },
        ],
        rows: [
          { status: "待批核 PENDING", count: String(input.approvals.pending) },
          { status: "已批核 APPROVED", count: String(input.approvals.approved) },
          { status: "已拒絕 REJECTED", count: String(input.approvals.rejected) },
        ],
      },
      {
        heading: "本期審計摘要（按動作）",
        columns: [
          { key: "action", label: "動作 Action" },
          { key: "count", label: "次數", align: "right", width: "18%" },
        ],
        rows: input.auditByAction.map((a) => ({
          action: a.action,
          count: String(a.count),
        })),
      },
      {
        heading: "最近審計紀錄",
        columns: [
          { key: "createdAt", label: "時間", width: "22%" },
          { key: "action", label: "動作", width: "22%" },
          { key: "entity", label: "對象", width: "20%" },
          { key: "userName", label: "操作者" },
        ],
        rows: input.recentAudit.map((a) => ({
          createdAt: formatDateDisplay(a.createdAt),
          action: a.action,
          entity: a.entity,
          userName: a.userName,
        })),
      },
    ],
    notes: ["審計日誌只可新增不可刪改；本報告讀取 AuditLog 摘要。"],
  };
}
