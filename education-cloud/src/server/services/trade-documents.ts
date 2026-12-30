/**
 * T1 貿易文件服務：報價（QUOTE）／發票（INVOICE）／收據（RECEIPT）／月結對帳單（STATEMENT）
 *
 * 統一流程：Input → Validate →（發票／收據經 postEntry 入帳）→ 渲染 PDF →
 *           歸檔 Dropbox exports → 記錄 sha256 → AuditLog
 *
 * 鐵律：
 *  - 所有正式分錄必須經 postEntry()（hash 鏈 + 快照 + 期間鎖 + audit）
 *  - 發票：Dr 1120 應收帳款 / Cr 收入科目（預設 4101）
 *  - 收據：Dr 1101 現金 或 1102 銀行 / Cr 1120 應收帳款
 *  - sourceEntryId 唯一（tdoc:invoice:<id> / tdoc:receipt:<id>）→ 重送唔會重複入帳
 *  - 每張文件 PDF 以 sha256 存證；Dropbox 未設定時唔會令流程失敗
 */
import { Prisma } from "@/generated/prisma/client";
import type {
  Company,
  InstallmentItem,
  Party,
  TradeDocument,
  TradeDocumentLine,
} from "@/generated/prisma/client";
import { prisma } from "@/server/db";
import { postEntry, voidEntry, PostingError, type EntrySource } from "@/server/services/posting";
import { emitEvent } from "@/server/integration/webhooks";
import { periodOf } from "@/server/accounting";
import { archivePdf, sha256Buffer, type ArchiveCategory } from "@/server/pdf/archive";
import { renderHtmlToPdf } from "@/server/pdf/render";
import { renderTradeDocumentHtml, type StatementView, type TradeDocumentPdfView } from "@/server/pdf/html";

export type TradeDocType = "QUOTE" | "INVOICE" | "RECEIPT" | "STATEMENT";

export class TradeDocumentError extends Error {
  code:
    | "VALIDATION"
    | "NOT_FOUND"
    | "CONFLICT"
    | "INVALID_STATUS"
    | "PERIOD_CLOSED"
    | "ACCOUNT_NOT_FOUND"
    | "FORBIDDEN"
    | "POSTING";
  constructor(code: TradeDocumentError["code"], message: string) {
    super(message);
    this.name = "TradeDocumentError";
    this.code = code;
  }
}

export type TradeLineInput = {
  description: string;
  qty: string | number;
  unit?: string | null;
  unitPrice: string | number;
  amount?: string | number | null;
};

export type InstallmentPlanInput =
  | Array<{ dueDate: string; amount: string | number }>
  | {
      count: number;
      firstDueDate?: string;
      intervalMonths?: number;
      amounts?: Array<string | number>;
    };

export type CreateTradeDocumentInput = {
  companyId: string;
  userId: string;
  docType: TradeDocType;
  partyId: string;
  issueDate: string;
  dueDate?: string | null;
  currency?: string;
  discount?: string | number;
  lines: TradeLineInput[];
  notes?: string | null;
  terms?: string | null;
  installments?: InstallmentPlanInput;
  revenueAccountCode?: string | null;
  sourceSystem?: string | null;
  sourceId?: string | null;
  ip?: string | null;
};

export type TradeDocumentWithRelations = TradeDocument & {
  lines: TradeDocumentLine[];
  installments: InstallmentItem[];
  party: Party;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const QTY_RE = /^\d{1,12}(\.\d{1,3})?$/;
const PRICE_RE = /^\d{1,14}(\.\d{1,2})?$/;
const AMOUNT_RE = /^\d{1,14}(\.\d{1,2})?$/;
const ZERO = new Prisma.Decimal(0);

function parseDate(value: string, field: string): Date {
  if (!DATE_RE.test(value)) {
    throw new TradeDocumentError("VALIDATION", `${field} 格式應為 YYYY-MM-DD`);
  }
  const d = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    throw new TradeDocumentError("VALIDATION", `${field} 不是有效日期`);
  }
  return d;
}

function formatDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addMonths(date: Date, months: number): Date {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth();
  const day = date.getUTCDate();
  const firstOfTarget = new Date(Date.UTC(y, m + months, 1));
  const lastDay = new Date(
    Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth() + 1, 0),
  ).getUTCDate();
  return new Date(
    Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth(), Math.min(day, lastDay)),
  );
}

function parseAmount(value: string | number | undefined | null, field: string): Prisma.Decimal {
  if (value === undefined || value === null || value === "") {
    throw new TradeDocumentError("VALIDATION", `${field} 必須填寫`);
  }
  const raw = typeof value === "number" ? String(value) : String(value).trim();
  if (!AMOUNT_RE.test(raw)) {
    throw new TradeDocumentError("VALIDATION", `${field} 金額格式錯誤（最多兩位小數）`);
  }
  return new Prisma.Decimal(raw);
}

type ComputedLine = {
  lineNo: number;
  description: string;
  qty: Prisma.Decimal;
  unit: string | null;
  unitPrice: Prisma.Decimal;
  amount: Prisma.Decimal;
};

function computeLines(lines: TradeLineInput[]): ComputedLine[] {
  return lines.map((line, index) => {
    const description = String(line.description ?? "").trim();
    if (!description) {
      throw new TradeDocumentError("VALIDATION", `第 ${index + 1} 行：描述不能空白`);
    }
    if (description.length > 500) {
      throw new TradeDocumentError("VALIDATION", `第 ${index + 1} 行：描述過長（最多 500 字）`);
    }
    const qtyRaw = typeof line.qty === "number" ? String(line.qty) : String(line.qty ?? "").trim();
    if (!QTY_RE.test(qtyRaw)) {
      throw new TradeDocumentError("VALIDATION", `第 ${index + 1} 行：數量格式錯誤`);
    }
    const qty = new Prisma.Decimal(qtyRaw);
    if (qty.lte(0)) {
      throw new TradeDocumentError("VALIDATION", `第 ${index + 1} 行：數量必須大於 0`);
    }
    const priceRaw =
      typeof line.unitPrice === "number"
        ? String(line.unitPrice)
        : String(line.unitPrice ?? "").trim();
    if (!PRICE_RE.test(priceRaw)) {
      throw new TradeDocumentError("VALIDATION", `第 ${index + 1} 行：單價格式錯誤`);
    }
    const unitPrice = new Prisma.Decimal(priceRaw);
    const amount = qty.mul(unitPrice).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    if (line.amount !== undefined && line.amount !== null && String(line.amount).trim() !== "") {
      const providedRaw = String(line.amount).trim();
      if (!AMOUNT_RE.test(providedRaw)) {
        throw new TradeDocumentError("VALIDATION", `第 ${index + 1} 行：金額格式錯誤`);
      }
      const provided = new Prisma.Decimal(providedRaw);
      if (!provided.equals(amount)) {
        throw new TradeDocumentError(
          "VALIDATION",
          `第 ${index + 1} 行：數量 × 單價 = ${amount.toFixed(2)}，與金額 ${provided.toFixed(2)} 不符`,
        );
      }
    }
    return {
      lineNo: index + 1,
      description,
      qty,
      unit: line.unit ? String(line.unit).trim().slice(0, 50) || null : null,
      unitPrice,
      amount,
    };
  });
}

function normaliseInstallments(
  input: InstallmentPlanInput | undefined,
  total: Prisma.Decimal,
  issueDate: Date,
): { seq: number; dueDate: Date; amount: Prisma.Decimal }[] {
  if (!input) return [];
  if (Array.isArray(input)) {
    if (input.length === 0) return [];
    const items = input.map((it, i) => {
      const dueDate = parseDate(it.dueDate, `第 ${i + 1} 期到期日`);
      const amount = parseAmount(it.amount, `第 ${i + 1} 期金額`);
      if (amount.lte(0)) {
        throw new TradeDocumentError("VALIDATION", `第 ${i + 1} 期金額必須大於 0`);
      }
      return { seq: i + 1, dueDate, amount };
    });
    const sum = items.reduce((s, it) => s.plus(it.amount), ZERO);
    if (!sum.equals(total)) {
      throw new TradeDocumentError(
        "VALIDATION",
        `分期金額合計 ${sum.toFixed(2)} 不等於文件總額 ${total.toFixed(2)}`,
      );
    }
    return items;
  }

  const count = input.count;
  if (!Number.isInteger(count) || count < 1 || count > 120) {
    throw new TradeDocumentError("VALIDATION", "分期期數必須為 1–120 的整數");
  }
  const interval = input.intervalMonths ?? 1;
  if (!Number.isInteger(interval) || interval < 1 || interval > 12) {
    throw new TradeDocumentError("VALIDATION", "分期間隔（月）必須為 1–12 的整數");
  }
  const firstDue = input.firstDueDate
    ? parseDate(input.firstDueDate, "首期到期日")
    : issueDate;

  let amounts: Prisma.Decimal[];
  if (input.amounts && input.amounts.length > 0) {
    if (input.amounts.length !== count) {
      throw new TradeDocumentError("VALIDATION", "分期金額數量必須等於期數");
    }
    amounts = input.amounts.map((a, i) => {
      const amt = parseAmount(a, `第 ${i + 1} 期金額`);
      if (amt.lte(0)) throw new TradeDocumentError("VALIDATION", `第 ${i + 1} 期金額必須大於 0`);
      return amt;
    });
    const sum = amounts.reduce((s, a) => s.plus(a), ZERO);
    if (!sum.equals(total)) {
      throw new TradeDocumentError(
        "VALIDATION",
        `分期金額合計 ${sum.toFixed(2)} 不等於文件總額 ${total.toFixed(2)}`,
      );
    }
  } else {
    const base = total.div(count).toDecimalPlaces(2, Prisma.Decimal.ROUND_DOWN);
    amounts = Array.from({ length: count }, (_, i) =>
      i === count - 1 ? total.minus(base.mul(count - 1)) : base,
    );
  }
  return amounts.map((amount, i) => ({
    seq: i + 1,
    dueDate: addMonths(firstDue, i * interval),
    amount,
  }));
}

function docPrefix(docType: TradeDocType, issueDate: string): string {
  const year = issueDate.slice(0, 4);
  const month = issueDate.slice(5, 7);
  switch (docType) {
    case "QUOTE":
      return `Q-${year}-`;
    case "INVOICE":
      return `INV-${year}-`;
    case "RECEIPT":
      return `RCT-${year}-`;
    case "STATEMENT":
      return `ST-${year}-${month}-`;
  }
}

function categoryFor(docType: TradeDocType): ArchiveCategory {
  switch (docType) {
    case "QUOTE":
      return "quotes";
    case "INVOICE":
      return "invoices";
    case "RECEIPT":
      return "receipts";
    case "STATEMENT":
      return "statements";
  }
}

function mapPostingError(e: unknown): never {
  if (e instanceof PostingError) {
    if (e.code === "PERIOD_CLOSED") throw new TradeDocumentError("PERIOD_CLOSED", e.message);
    if (e.code === "UNBALANCED") throw new TradeDocumentError("VALIDATION", e.message);
    if (e.code === "INVALID_ACCOUNT") throw new TradeDocumentError("ACCOUNT_NOT_FOUND", e.message);
    throw new TradeDocumentError("POSTING", e.message);
  }
  throw e;
}

/** 最佳努力推送整合 webhook（無 integration client 或推送失敗都唔影響主流程） */
async function emitTradeEvent(
  companyId: string,
  type: string,
  entity: string,
  entityId: string,
  data: Record<string, unknown>,
): Promise<void> {
  try {
    const client = await prisma.integrationClient.findFirst({
      where: { companyId, enabled: true },
      orderBy: { createdAt: "asc" },
    });
    if (!client) return;
    await emitEvent({ client, company: { id: companyId } as Company }, type, {
      entity,
      entityId,
      data,
    });
  } catch (e) {
    console.error("[trade-documents] webhook emit failed:", e);
  }
}

async function audit(
  input: {
    companyId: string;
    userId: string | null;
    action: string;
    entityId: string;
    details: Record<string, unknown>;
    ip?: string | null;
  },
): Promise<void> {
  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId,
      action: input.action,
      entity: "TradeDocument",
      entityId: input.entityId,
      details: input.details as Prisma.InputJsonValue,
      ip: input.ip ?? null,
    },
  });
}

// ============================================================
// create
// ============================================================

export async function createTradeDocument(
  input: CreateTradeDocumentInput,
): Promise<TradeDocumentWithRelations> {
  if (!["QUOTE", "INVOICE", "RECEIPT", "STATEMENT"].includes(input.docType)) {
    throw new TradeDocumentError("VALIDATION", `不支援的文件類型：${input.docType}`);
  }
  const issueDate = parseDate(input.issueDate, "issueDate");
  const dueDate = input.dueDate ? parseDate(input.dueDate, "dueDate") : null;
  const currency = (input.currency ?? "HKD").trim().toUpperCase() || "HKD";
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new TradeDocumentError("VALIDATION", "currency 必須為 3 位貨幣代碼（例如 HKD）");
  }
  if (input.notes && input.notes.length > 5000) {
    throw new TradeDocumentError("VALIDATION", "notes 過長（最多 5000 字）");
  }
  if (input.terms && input.terms.length > 5000) {
    throw new TradeDocumentError("VALIDATION", "terms 過長（最多 5000 字）");
  }

  const isStatement = input.docType === "STATEMENT";
  const rawLines = input.lines ?? [];
  if (!isStatement && rawLines.length === 0) {
    throw new TradeDocumentError("VALIDATION", "文件至少需要一行明細");
  }
  if (rawLines.length > 200) {
    throw new TradeDocumentError("VALIDATION", "明細行數過多（最多 200 行）");
  }
  const lines = isStatement ? [] : computeLines(rawLines);
  const subtotal = lines.reduce((s, l) => s.plus(l.amount), ZERO);

  const discount = input.discount !== undefined && input.discount !== null && input.discount !== ""
    ? parseAmount(input.discount, "discount")
    : ZERO;
  if (discount.lt(0)) {
    throw new TradeDocumentError("VALIDATION", "折扣不可為負數");
  }
  if (discount.gt(subtotal)) {
    throw new TradeDocumentError("VALIDATION", "折扣不可大於小計");
  }
  const total = subtotal.minus(discount);
  if (!isStatement && total.lte(0)) {
    throw new TradeDocumentError("VALIDATION", "文件總額必須大於 0");
  }
  const installments =
    input.installments && !isStatement && !(Array.isArray(input.installments) && input.installments.length === 0)
      ? normaliseInstallments(input.installments, total, issueDate)
      : [];
  if (installments.length > 0 && input.docType === "RECEIPT") {
    throw new TradeDocumentError("VALIDATION", "收據不支援分期付款");
  }
  if (isStatement && input.installments) {
    throw new TradeDocumentError("VALIDATION", "月結對帳單不支援分期付款");
  }

  const revenueAccountCode =
    input.revenueAccountCode !== undefined
      ? input.revenueAccountCode
      : isStatement || input.docType === "RECEIPT"
        ? null
        : "4101";
  if (revenueAccountCode) {
    if (!/^\d{4}$/.test(revenueAccountCode)) {
      throw new TradeDocumentError("VALIDATION", "revenueAccountCode 格式錯誤（4 位數字）");
    }
  }

  const created = await prisma.$transaction(async (tx) => {
    // 鎖定公司列：docNo 順序產生（防並發撞號）
    await tx.$queryRaw`SELECT id FROM companies WHERE id = ${input.companyId} FOR UPDATE`;

    const party = await tx.party.findFirst({
      where: { id: input.partyId, companyId: input.companyId },
      select: { id: true },
    });
    if (!party) {
      throw new TradeDocumentError("NOT_FOUND", "找不到往來對象（Party）");
    }
    if (revenueAccountCode) {
      const account = await tx.accountChart.findFirst({
        where: { companyId: input.companyId, code: revenueAccountCode, isActive: true },
        select: { code: true, type: true },
      });
      if (!account) {
        throw new TradeDocumentError("ACCOUNT_NOT_FOUND", `收入科目不存在：${revenueAccountCode}`);
      }
    }

    const prefix = docPrefix(input.docType, input.issueDate);
    const existing = await tx.tradeDocument.findMany({
      where: { companyId: input.companyId, docType: input.docType, docNo: { startsWith: prefix } },
      select: { docNo: true },
    });
    let max = 0;
    for (const row of existing) {
      const n = Number(row.docNo.slice(prefix.length));
      if (Number.isInteger(n) && n > max) max = n;
    }
    const docNo = `${prefix}${String(max + 1).padStart(4, "0")}`;

    const doc = await tx.tradeDocument.create({
      data: {
        companyId: input.companyId,
        docType: input.docType,
        docNo,
        partyId: input.partyId,
        issueDate,
        dueDate,
        currency,
        subtotal,
        discount,
        total,
        notes: input.notes ?? null,
        terms: input.terms ?? null,
        status: "DRAFT",
        revenueAccountCode,
        sourceSystem: input.sourceSystem ?? null,
        sourceId: input.sourceId ?? null,
        createdById: input.userId,
        lines: {
          create: lines.map((l) => ({
            companyId: input.companyId,
            lineNo: l.lineNo,
            description: l.description,
            qty: l.qty,
            unit: l.unit,
            unitPrice: l.unitPrice,
            amount: l.amount,
          })),
        },
        installments: {
          create: installments.map((it) => ({
            companyId: input.companyId,
            seq: it.seq,
            dueDate: it.dueDate,
            amount: it.amount,
          })),
        },
      },
      include: {
        lines: { orderBy: { lineNo: "asc" } },
        installments: { orderBy: { seq: "asc" } },
        party: true,
      },
    });

    await tx.auditLog.create({
      data: {
        companyId: input.companyId,
        userId: input.userId,
        action: "TRADE_DOC_CREATE",
        entity: "TradeDocument",
        entityId: doc.id,
        details: {
          docType: doc.docType,
          docNo: doc.docNo,
          partyId: doc.partyId,
          total: doc.total.toFixed(2),
          lineCount: lines.length,
          installmentCount: installments.length,
          sourceSystem: input.sourceSystem ?? null,
          sourceId: input.sourceId ?? null,
        },
        ip: input.ip ?? null,
      },
    });

    return doc;
  });

  return created;
}

// ============================================================
// statement data (month-end customer statement)
// ============================================================

function lastDayOfMonth(period: string): Date {
  const [y, m] = period.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)); // day 0 of next month = last day
}

export async function buildStatementView(input: {
  companyId: string;
  partyId: string;
  period: string;
}): Promise<StatementView> {
  const period = input.period;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    throw new TradeDocumentError("VALIDATION", "period 格式應為 YYYY-MM");
  }
  const [y, m] = period.split("-").map(Number);
  const monthStart = new Date(Date.UTC(y, m - 1, 1));
  const monthEnd = lastDayOfMonth(period);
  const monthEndExclusive = new Date(Date.UTC(y, m, 1));

  const [invoices, receipts] = await Promise.all([
    prisma.tradeDocument.findMany({
      where: {
        companyId: input.companyId,
        partyId: input.partyId,
        docType: "INVOICE",
        status: { not: "VOID" },
        issueDate: { lt: monthEndExclusive },
      },
      orderBy: [{ issueDate: "asc" }, { docNo: "asc" }],
    }),
    prisma.tradeDocument.findMany({
      where: {
        companyId: input.companyId,
        partyId: input.partyId,
        docType: "RECEIPT",
        status: { not: "VOID" },
        issueDate: { lt: monthEndExclusive },
      },
      orderBy: [{ issueDate: "asc" }, { docNo: "asc" }],
    }),
  ]);

  const sumTotal = (docs: TradeDocument[]) =>
    docs.reduce((s, d) => s.plus(d.total), ZERO);

  const openingInvoiceDocs = invoices.filter((d) => d.issueDate < monthStart);
  const openingReceiptDocs = receipts.filter((d) => d.issueDate < monthStart);
  const monthInvoiceDocs = invoices.filter(
    (d) => d.issueDate >= monthStart && d.issueDate < monthEndExclusive,
  );
  const monthReceiptDocs = receipts.filter(
    (d) => d.issueDate >= monthStart && d.issueDate < monthEndExclusive,
  );

  const opening = sumTotal(openingInvoiceDocs).minus(sumTotal(openingReceiptDocs));
  const totalInvoiced = sumTotal(monthInvoiceDocs);
  const totalReceived = sumTotal(monthReceiptDocs);
  const closing = opening.plus(totalInvoiced).minus(totalReceived);

  const timeline: Array<{ date: Date; order: number; doc: TradeDocument; type: "invoice" | "receipt" }> = [
    ...monthInvoiceDocs.map((doc) => ({ date: doc.issueDate, order: 0, doc, type: "invoice" as const })),
    ...monthReceiptDocs.map((doc) => ({ date: doc.issueDate, order: 1, doc, type: "receipt" as const })),
  ].sort(
    (a, b) =>
      a.date.getTime() - b.date.getTime() ||
      a.order - b.order ||
      a.doc.docNo.localeCompare(b.doc.docNo),
  );

  let running = opening;
  const rows: StatementView["rows"] = timeline.map((item) => {
    const isInvoice = item.type === "invoice";
    running = isInvoice ? running.plus(item.doc.total) : running.minus(item.doc.total);
    return {
      date: formatDate(item.date),
      type: isInvoice ? "發票 Invoice" : "收款 Receipt",
      ref: item.doc.docNo,
      description: item.doc.notes?.trim() || (isInvoice ? "銷售發票" : "客戶收款"),
      debit: isInvoice ? item.doc.total.toFixed(2) : "",
      credit: isInvoice ? "" : item.doc.total.toFixed(2),
      balance: running.toFixed(2),
    };
  });

  // AR aging as of month end（FIFO：收款按發票日期先後沖銷）
  let receiptPool = sumTotal(receipts);
  const outstanding: Array<{
    docNo: string;
    issueDate: string;
    dueDate: string;
    total: Prisma.Decimal;
    paid: Prisma.Decimal;
    balance: Prisma.Decimal;
  }> = [];
  for (const inv of invoices) {
    const applied = receiptPool.gte(inv.total) ? inv.total : receiptPool;
    receiptPool = receiptPool.minus(applied);
    const balance = inv.total.minus(applied);
    if (balance.gt(0)) {
      outstanding.push({
        docNo: inv.docNo,
        issueDate: formatDate(inv.issueDate),
        dueDate: formatDate(inv.dueDate ?? inv.issueDate),
        total: inv.total,
        paid: applied,
        balance,
      });
    }
  }

  const aging = {
    current: ZERO,
    d1_30: ZERO,
    d31_60: ZERO,
    d61_90: ZERO,
    d90plus: ZERO,
    total: ZERO,
  };
  for (const inv of outstanding) {
    const due = new Date(`${inv.dueDate}T00:00:00.000Z`);
    const daysOverdue = Math.floor((monthEnd.getTime() - due.getTime()) / 86_400_000);
    if (daysOverdue <= 0) aging.current = aging.current.plus(inv.balance);
    else if (daysOverdue <= 30) aging.d1_30 = aging.d1_30.plus(inv.balance);
    else if (daysOverdue <= 60) aging.d31_60 = aging.d31_60.plus(inv.balance);
    else if (daysOverdue <= 90) aging.d61_90 = aging.d61_90.plus(inv.balance);
    else aging.d90plus = aging.d90plus.plus(inv.balance);
    aging.total = aging.total.plus(inv.balance);
  }

  return {
    period,
    monthStart: formatDate(monthStart),
    monthEnd: formatDate(monthEnd),
    openingBalance: opening.toFixed(2),
    rows,
    totalInvoiced: totalInvoiced.toFixed(2),
    totalReceived: totalReceived.toFixed(2),
    closingBalance: closing.toFixed(2),
    aging: {
      current: aging.current.toFixed(2),
      d1_30: aging.d1_30.toFixed(2),
      d31_60: aging.d31_60.toFixed(2),
      d61_90: aging.d61_90.toFixed(2),
      d90plus: aging.d90plus.toFixed(2),
      total: aging.total.toFixed(2),
    },
    invoices: outstanding.map((o) => ({
      docNo: o.docNo,
      issueDate: o.issueDate,
      dueDate: o.dueDate,
      total: o.total.toFixed(2),
      paid: o.paid.toFixed(2),
      balance: o.balance.toFixed(2),
    })),
  };
}

// ============================================================
// PDF view + render
// ============================================================

async function buildTradeDocumentView(
  doc: TradeDocumentWithRelations,
  company: Pick<Company, "name" | "code">,
  party: Party,
): Promise<TradeDocumentPdfView> {
  const statement =
    doc.docType === "STATEMENT"
      ? await buildStatementView({
          companyId: doc.companyId,
          partyId: doc.partyId,
          period: periodOf(doc.issueDate),
        })
      : null;

  return {
    docType: doc.docType,
    docNo: doc.docNo,
    status: doc.status,
    issueDate: formatDate(doc.issueDate),
    dueDate: doc.dueDate ? formatDate(doc.dueDate) : null,
    currency: doc.currency,
    party: {
      name: party.name,
      brNumber: party.brNumber,
      address: party.address,
      phone: party.phone,
      email: party.email,
    },
    company: {
      name: company.name,
      code: company.code,
    },
    lines: doc.lines.map((l) => ({
      description: l.description,
      qty: l.qty.toFixed(3),
      unit: l.unit,
      unitPrice: l.unitPrice.toFixed(2),
      amount: l.amount.toFixed(2),
    })),
    subtotal: doc.subtotal.toFixed(2),
    discount: doc.discount.toFixed(2),
    total: doc.total.toFixed(2),
    notes: doc.notes,
    terms: doc.terms,
    installments: doc.installments.map((it) => ({
      seq: it.seq,
      dueDate: formatDate(it.dueDate),
      amount: it.amount.toFixed(2),
      paidAt: it.paidAt ? formatDate(it.paidAt) : null,
    })),
    statement,
    meta: [
      ...(doc.sourceSystem ? [{ label: "來源 Source", value: `${doc.sourceSystem}${doc.sourceId ? ` · ${doc.sourceId}` : ""}` }] : []),
    ],
    generatedAt: new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC",
  };
}

async function fetchDocumentContext(companyId: string, documentId: string) {
  const doc = await prisma.tradeDocument.findFirst({
    where: { id: documentId, companyId },
    include: {
      lines: { orderBy: { lineNo: "asc" } },
      installments: { orderBy: { seq: "asc" } },
      party: true,
    },
  });
  if (!doc) throw new TradeDocumentError("NOT_FOUND", "找不到貿易文件");
  const company = await prisma.company.findUniqueOrThrow({
    where: { id: companyId },
    select: { name: true, code: true },
  });
  return { doc, company };
}

/** 取得（重新渲染）PDF buffer + sha256；唔需要 PDF 已存在 */
export async function getTradeDocumentPdf(input: {
  companyId: string;
  documentId: string;
}): Promise<{
  document: TradeDocumentWithRelations;
  buffer: Buffer;
  sha256: string;
  sizeBytes: number;
  filename: string;
}> {
  const { doc, company } = await fetchDocumentContext(input.companyId, input.documentId);
  const view = await buildTradeDocumentView(doc, company, doc.party);
  const html = renderTradeDocumentHtml(view);
  const buffer = await renderHtmlToPdf(html);
  return {
    document: doc,
    buffer,
    sha256: sha256Buffer(buffer),
    sizeBytes: buffer.length,
    filename: `${company.code}-${doc.docNo}.pdf`,
  };
}

// ============================================================
// issue
// ============================================================

async function findExistingEntry(
  companyId: string,
  sourceEntryId: string,
): Promise<{ entryId: string; entryNo: number; hash: string } | null> {
  const existing = await prisma.journalEntry.findUnique({
    where: { companyId_sourceEntryId: { companyId, sourceEntryId } },
    select: { id: true, entryNo: true, hash: true },
  });
  return existing ? { entryId: existing.id, entryNo: existing.entryNo, hash: existing.hash } : null;
}

async function postOrReuse(input: {
  companyId: string;
  userId: string;
  entryDate: string;
  description: string;
  lines: { accountCode: string; debit: string; credit: string; description?: string }[];
  source: EntrySource;
  ip?: string | null;
}): Promise<{ entryId: string; entryNo: number; hash: string; duplicate: boolean }> {
  const sourceEntryId = input.source.sourceEntryId!;
  const existing = await findExistingEntry(input.companyId, sourceEntryId);
  if (existing) return { ...existing, duplicate: true };
  try {
    const result = await postEntry({
      companyId: input.companyId,
      userId: input.userId,
      entryDate: input.entryDate,
      description: input.description,
      lines: input.lines,
      ip: input.ip,
      source: input.source,
    });
    return { entryId: result.entryId, entryNo: result.entryNo, hash: result.hash, duplicate: false };
  } catch (e) {
    // postEntry retries P2002 and then throws CHAIN_CONFLICT, so a concurrent
    // winner is recovered by sourceEntryId rather than by the raw Prisma code.
    const raced = await findExistingEntry(input.companyId, sourceEntryId);
    if (raced) return { ...raced, duplicate: true };
    mapPostingError(e);
  }
}

async function renderAndArchive(
  doc: TradeDocumentWithRelations,
  company: Pick<Company, "name" | "code">,
): Promise<{ sha256: string; pdfPath: string | null; archiveMode: string }> {
  const view = await buildTradeDocumentView(doc, company, doc.party);
  const html = renderTradeDocumentHtml(view);
  const buffer = await renderHtmlToPdf(html);
  const sha256 = sha256Buffer(buffer);
  const archived = await archivePdf({
    companyCode: company.code,
    category: categoryFor(doc.docType),
    filename: `${company.code}-${doc.docNo}.pdf`,
    buffer,
  });
  return { sha256, pdfPath: archived.pdfPath, archiveMode: archived.mode };
}

export type IssueTradeDocumentInput = {
  companyId: string;
  userId: string;
  documentId: string;
  ip?: string | null;
  /** RECEIPT：1101 現金 / 1102 銀行（預設 1102） */
  bankAccountCode?: "1101" | "1102";
  /** RECEIPT：沖銷指定發票（同公司、同客戶） */
  applyToDocumentId?: string | null;
};

export type IssueTradeDocumentResult = {
  document: TradeDocumentWithRelations;
  alreadyIssued: boolean;
  journalEntryId: string | null;
  journalEntryNo: number | null;
  sha256: string | null;
  pdfPath: string | null;
  archiveMode: string | null;
};

export async function issueTradeDocument(
  input: IssueTradeDocumentInput,
): Promise<IssueTradeDocumentResult> {
  const { doc, company } = await fetchDocumentContext(input.companyId, input.documentId);

  if (doc.status === "VOID") {
    throw new TradeDocumentError("INVALID_STATUS", "文件已作廢，不可發出");
  }
  if (doc.status !== "DRAFT") {
    return {
      document: doc,
      alreadyIssued: true,
      journalEntryId: doc.journalEntryId,
      journalEntryNo: null,
      sha256: doc.pdfSha256,
      pdfPath: doc.pdfPath,
      archiveMode: null,
    };
  }

  let journalEntryId = doc.journalEntryId;
  let journalEntryNo: number | null = null;

  if (doc.docType === "INVOICE") {
    const revenueAccount = doc.revenueAccountCode ?? "4101";
    const total = doc.total.toFixed(2);
    const posted = await postOrReuse({
      companyId: input.companyId,
      userId: input.userId,
      entryDate: formatDate(doc.issueDate),
      description: `發票 ${doc.docNo} — ${doc.party.name}`,
      lines: [
        {
          accountCode: "1120",
          debit: total,
          credit: "0",
          description: `發票 ${doc.docNo}`,
        },
        {
          accountCode: revenueAccount,
          debit: "0",
          credit: total,
          description: `發票 ${doc.docNo}`,
        },
      ],
      source: {
        sourceSystem: "trade_document",
        sourceEntryId: `tdoc:invoice:${doc.id}`,
        sourceType: "invoice",
        sourceNumber: doc.docNo,
        partyId: doc.partyId,
      },
      ip: input.ip,
    });
    journalEntryId = posted.entryId;
    journalEntryNo = posted.entryNo;
  } else if (doc.docType === "RECEIPT") {
    const cashAccount = input.bankAccountCode ?? "1102";
    if (cashAccount !== "1101" && cashAccount !== "1102") {
      throw new TradeDocumentError("VALIDATION", "bankAccountCode 必須為 1101（現金）或 1102（銀行）");
    }
    // 先驗證連結發票（同公司、同客戶、未作廢），避免入帳後才失敗
    const linkedInvoice = input.applyToDocumentId
      ? await prisma.tradeDocument.findFirst({
          where: {
            id: input.applyToDocumentId,
            companyId: input.companyId,
            docType: "INVOICE",
            status: { not: "VOID" },
          },
          include: { installments: { orderBy: { seq: "asc" } } },
        })
      : null;
    if (input.applyToDocumentId && !linkedInvoice) {
      throw new TradeDocumentError("NOT_FOUND", "找不到要沖銷的發票");
    }
    if (linkedInvoice && linkedInvoice.partyId !== doc.partyId) {
      throw new TradeDocumentError("VALIDATION", "收據與發票必須屬於同一客戶");
    }

    const total = doc.total.toFixed(2);
    const posted = await postOrReuse({
      companyId: input.companyId,
      userId: input.userId,
      entryDate: formatDate(doc.issueDate),
      description: `收據 ${doc.docNo} — ${doc.party.name}`,
      lines: [
        {
          accountCode: cashAccount,
          debit: total,
          credit: "0",
          description: `收據 ${doc.docNo}`,
        },
        {
          accountCode: "1120",
          debit: "0",
          credit: total,
          description: `收據 ${doc.docNo}`,
        },
      ],
      source: {
        sourceSystem: "trade_document",
        sourceEntryId: `tdoc:receipt:${doc.id}`,
        sourceType: "receipt",
        sourceNumber: doc.docNo,
        partyId: doc.partyId,
      },
      ip: input.ip,
    });
    journalEntryId = posted.entryId;
    journalEntryNo = posted.entryNo;

    // 沖銷連結發票及分期（按 seq 先後）
    if (linkedInvoice) {
      let remaining = doc.total;
      for (const inst of linkedInvoice.installments) {
        if (inst.paidAt) continue;
        if (remaining.gte(inst.amount)) {
          await prisma.installmentItem.update({
            where: { id: inst.id },
            data: { paidAt: new Date(), journalEntryId: posted.entryId },
          });
          remaining = remaining.minus(inst.amount);
        } else {
          break;
        }
      }
      if (doc.total.gte(linkedInvoice.total)) {
        await prisma.tradeDocument.update({
          where: { id: linkedInvoice.id },
          data: { status: "PAID" },
        });
      }
      if (!doc.sourceId) {
        await prisma.tradeDocument.update({
          where: { id: doc.id },
          data: { sourceId: linkedInvoice.id },
        });
      }
    }
  }
  // QUOTE / STATEMENT：不需要入帳

  // 狀態 → ISSUED
  await prisma.tradeDocument.update({
    where: { id: doc.id },
    data: { status: "ISSUED", journalEntryId },
  });

  // 重新載入（含更新後狀態）→ 渲染 PDF → 歸檔
  const updated = await prisma.tradeDocument.findUniqueOrThrow({
    where: { id: doc.id },
    include: {
      lines: { orderBy: { lineNo: "asc" } },
      installments: { orderBy: { seq: "asc" } },
      party: true,
    },
  });
  const pdf = await renderAndArchive(updated, company);

  const finalDoc = await prisma.tradeDocument.update({
    where: { id: doc.id },
    data: { pdfSha256: pdf.sha256, pdfPath: pdf.pdfPath },
    include: {
      lines: { orderBy: { lineNo: "asc" } },
      installments: { orderBy: { seq: "asc" } },
      party: true,
    },
  });

  await audit({
    companyId: input.companyId,
    userId: input.userId,
    action: "TRADE_DOC_ISSUE",
    entityId: doc.id,
    details: {
      docType: doc.docType,
      docNo: doc.docNo,
      total: doc.total.toFixed(2),
      status: "ISSUED",
      journalEntryId,
      journalEntryNo,
      sha256: pdf.sha256,
      pdfPath: pdf.pdfPath,
      archiveMode: pdf.archiveMode,
      applyToDocumentId: input.applyToDocumentId ?? null,
    },
    ip: input.ip,
  });

  await emitTradeEvent(input.companyId, "trade_document.issued", "TradeDocument", doc.id, {
    docType: doc.docType,
    docNo: doc.docNo,
    docId: doc.id,
    partyId: doc.partyId,
    total: doc.total.toFixed(2),
    journalEntryId,
    sha256: pdf.sha256,
  });

  return {
    document: finalDoc,
    alreadyIssued: false,
    journalEntryId,
    journalEntryNo,
    sha256: pdf.sha256,
    pdfPath: pdf.pdfPath,
    archiveMode: pdf.archiveMode,
  };
}

// ============================================================
// void
// ============================================================

export async function voidTradeDocument(input: {
  companyId: string;
  userId: string;
  documentId: string;
  ip?: string | null;
}): Promise<{ document: TradeDocumentWithRelations; alreadyVoid: boolean }> {
  // 只有 ADMIN / OWNER 可以作廢
  const membership = await prisma.userCompany.findUnique({
    where: { userId_companyId: { userId: input.userId, companyId: input.companyId } },
    select: { role: true },
  });
  if (!membership || (membership.role !== "ADMIN" && membership.role !== "OWNER")) {
    throw new TradeDocumentError("FORBIDDEN", "只有 ADMIN／OWNER 可以作廢文件");
  }

  const { doc, company } = await fetchDocumentContext(input.companyId, input.documentId);
  if (doc.status === "VOID") {
    return { document: doc, alreadyVoid: true };
  }

  if (doc.journalEntryId) {
    const entry = await prisma.journalEntry.findFirst({
      where: { id: doc.journalEntryId, companyId: input.companyId },
      select: { id: true, entryDate: true, status: true },
    });
    if (entry) {
      const period = periodOf(entry.entryDate);
      const lock = await prisma.periodLock.findUnique({
        where: { companyId_period: { companyId: input.companyId, period } },
        select: { id: true },
      });
      if (lock) {
        throw new TradeDocumentError("PERIOD_CLOSED", `期間 ${period} 已結帳鎖定，不可作廢`);
      }
      if (entry.status === "POSTED") {
        await voidEntry({
          companyId: input.companyId,
          userId: input.userId,
          entryId: entry.id,
          ip: input.ip,
        });
      }
    }
  }

  await prisma.$transaction(async (tx) => {
    await tx.tradeDocument.update({
      where: { id: doc.id },
      data: { status: "VOID" },
    });

    if (doc.docType === "INVOICE") {
      await tx.installmentItem.updateMany({
        where: { documentId: doc.id, paidAt: { not: null } },
        data: { paidAt: null, journalEntryId: null },
      });
    }

    // 收據作廢：還原被沖銷發票狀態及分期付款標記
    if (doc.docType === "RECEIPT" && doc.sourceId && doc.journalEntryId) {
      const invoice = await tx.tradeDocument.findFirst({
        where: { id: doc.sourceId, companyId: input.companyId, docType: "INVOICE" },
        select: { id: true, status: true },
      });
      if (invoice) {
        if (invoice.status === "PAID") {
          await tx.tradeDocument.update({
            where: { id: invoice.id },
            data: { status: "ISSUED" },
          });
        }
        await tx.installmentItem.updateMany({
          where: { documentId: invoice.id, journalEntryId: doc.journalEntryId },
          data: { paidAt: null, journalEntryId: null },
        });
      }
    }
  });

  // 重新渲染（帶 VOID 水印）並歸檔；失敗唔影響作廢結果
  let sha256: string | null = null;
  let pdfPath: string | null = doc.pdfPath;
  try {
    const updated = await prisma.tradeDocument.findUniqueOrThrow({
      where: { id: doc.id },
      include: {
        lines: { orderBy: { lineNo: "asc" } },
        installments: { orderBy: { seq: "asc" } },
        party: true,
      },
    });
    const pdf = await renderAndArchive(updated, company);
    sha256 = pdf.sha256;
    pdfPath = pdf.pdfPath ?? doc.pdfPath;
  } catch (e) {
    console.error("[trade-documents] void PDF re-render failed:", e);
  }

  const finalDoc = await prisma.tradeDocument.update({
    where: { id: doc.id },
    data: {
      ...(sha256 ? { pdfSha256: sha256 } : {}),
      pdfPath,
    },
    include: {
      lines: { orderBy: { lineNo: "asc" } },
      installments: { orderBy: { seq: "asc" } },
      party: true,
    },
  });

  await audit({
    companyId: input.companyId,
    userId: input.userId,
    action: "TRADE_DOC_VOID",
    entityId: doc.id,
    details: {
      docType: doc.docType,
      docNo: doc.docNo,
      previousStatus: doc.status,
      voidedJournalEntryId: doc.journalEntryId,
      sha256,
    },
    ip: input.ip,
  });

  await emitTradeEvent(input.companyId, "trade_document.voided", "TradeDocument", doc.id, {
    docType: doc.docType,
    docNo: doc.docNo,
    docId: doc.id,
    previousStatus: doc.status,
  });

  return { document: finalDoc, alreadyVoid: false };
}

// ============================================================
// list / get
// ============================================================

export type ListTradeDocumentsInput = {
  companyId: string;
  docType?: TradeDocType;
  status?: TradeDocument["status"];
  partyId?: string;
  fromDate?: string;
  toDate?: string;
  limit?: number;
};

export async function listTradeDocuments(input: ListTradeDocumentsInput) {
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 500);
  const where: Prisma.TradeDocumentWhereInput = {
    companyId: input.companyId,
    ...(input.docType ? { docType: input.docType } : {}),
    ...(input.status ? { status: input.status } : {}),
    ...(input.partyId ? { partyId: input.partyId } : {}),
    ...(input.fromDate || input.toDate
      ? {
          issueDate: {
            ...(input.fromDate ? { gte: parseDate(input.fromDate, "fromDate") } : {}),
            ...(input.toDate ? { lte: parseDate(input.toDate, "toDate") } : {}),
          },
        }
      : {}),
  };
  const docs = await prisma.tradeDocument.findMany({
    where,
    orderBy: [{ issueDate: "desc" }, { createdAt: "desc" }],
    take: limit,
    include: {
      party: { select: { id: true, name: true, partyNo: true, externalId: true } },
      installments: { select: { seq: true, dueDate: true, amount: true, paidAt: true } },
      _count: { select: { lines: true } },
    },
  });
  return docs;
}

export async function getTradeDocument(input: {
  companyId: string;
  documentId: string;
}): Promise<TradeDocumentWithRelations> {
  const { doc } = await fetchDocumentContext(input.companyId, input.documentId);
  return doc;
}

/** 供外部（如整合 API）用 docNo 查文件 */
export async function findTradeDocumentByDocNo(input: {
  companyId: string;
  docNo: string;
}): Promise<TradeDocumentWithRelations | null> {
  return prisma.tradeDocument.findFirst({
    where: { companyId: input.companyId, docNo: input.docNo },
    include: {
      lines: { orderBy: { lineNo: "asc" } },
      installments: { orderBy: { seq: "asc" } },
      party: true,
    },
  });
}
