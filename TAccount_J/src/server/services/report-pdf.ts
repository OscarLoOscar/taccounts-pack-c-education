/**
 * T0 營商智庫報告 PDF 服務
 *  - 7 款報告：journal-logic / asset-classification / ad-spend / cost-reduction /
 *              profitability / automation-efficiency / company-workflow
 *  - 報表查詢經 ledger-queries（快照 + 本期異動，禁止全表 SUM）
 *  - 輸出：HTML → PDF → sha256 → Dropbox exports/reports → AuditLog
 */
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/server/db";
import { prevPeriod } from "@/server/accounting";
import {
  getBalanceSheet,
  getEntriesByPeriod,
  getIncomeStatement,
  getTrialBalance,
} from "@/server/ledger-queries";
import { archivePdf, sha256Buffer } from "@/server/pdf/archive";
import { renderHtmlToPdf } from "@/server/pdf/render";
import { renderReportHtml, type PdfCompanyView, type ReportView } from "@/server/pdf/html";
import {
  buildAdSpendView,
  buildAssetClassificationView,
  buildAutomationEfficiencyView,
  buildCompanyWorkflowView,
  buildCostReductionView,
  buildJournalLogicView,
  buildProfitabilityView,
  REPORT_META,
  REPORT_TYPES,
  type ReportType,
} from "@/server/pdf/report-templates";

export { REPORT_TYPES };
export type { ReportType };

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const ZERO = new Prisma.Decimal(0);

export class ReportPdfError extends Error {
  code: "VALIDATION" | "NOT_FOUND";
  constructor(code: ReportPdfError["code"], message: string) {
    super(message);
    this.name = "ReportPdfError";
    this.code = code;
  }
}

export type GenerateReportPdfInput = {
  companyId: string;
  userId: string | null;
  type: ReportType;
  period: string;
  ip?: string | null;
  /** journal-logic：可指定要講解嘅分錄 ID（否則取本期前 12 筆） */
  selectedEntryIds?: string[];
};

export type ReportPdfResult = {
  type: ReportType;
  period: string;
  title: string;
  ecst: string;
  filename: string;
  sha256: string;
  sizeBytes: number;
  pdfPath: string | null;
  archiveMode: string;
  buffer: Buffer;
};

function nowStamp(): string {
  return new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

function monthBounds(period: string): { start: Date; end: Date } {
  const [y, m] = period.split("-").map(Number);
  return {
    start: new Date(Date.UTC(y, m - 1, 1)),
    end: new Date(Date.UTC(y, m, 1)),
  };
}

async function buildView(input: {
  company: PdfCompanyView;
  companyId: string;
  type: ReportType;
  period: string;
  selectedEntryIds?: string[];
}): Promise<ReportView> {
  const { company, companyId, period } = input;
  const generatedAt = nowStamp();
  const prev = prevPeriod(period);
  const { start, end } = monthBounds(period);

  switch (input.type) {
    case "journal-logic": {
      const allEntries = await getEntriesByPeriod(prisma, companyId, period, period);
      let entries = allEntries.filter((e) => e.status === "POSTED");
      if (input.selectedEntryIds && input.selectedEntryIds.length > 0) {
        const wanted = new Set(input.selectedEntryIds);
        entries = entries.filter((e) => wanted.has(e.id));
      }
      const tb = await getTrialBalance(prisma, companyId, period);
      return buildJournalLogicView({
        company,
        period,
        generatedAt,
        entries: entries.map((e) => ({
          entryNo: e.entryNo,
          entryDate: e.entryDate.toISOString().slice(0, 10),
          description: e.description,
          lines: e.lines.map((l) => ({
            accountCode: l.accountCode,
            accountName: l.account?.name ?? l.accountCode,
            debit: l.debit.toFixed(2),
            credit: l.credit.toFixed(2),
          })),
        })),
        trialBalance: {
          rows: tb.rows
            .filter((r) => !r.debit.isZero() || !r.credit.isZero())
            .map((r) => ({
              code: r.code,
              name: r.name,
              debit: r.debit.toFixed(2),
              credit: r.credit.toFixed(2),
            })),
          totalDebit: tb.totalDebit.toFixed(2),
          totalCredit: tb.totalCredit.toFixed(2),
          balanced: tb.balanced,
        },
      });
    }

    case "asset-classification": {
      const bs = await getBalanceSheet(prisma, companyId, period);
      return buildAssetClassificationView({
        company,
        period,
        generatedAt,
        assets: bs.assets
          .filter((a) => !a.balance.isZero() || a.code.startsWith("18"))
          .map((a) => ({
            code: a.code,
            name: a.name,
            balance: a.balance.toFixed(2),
          })),
      });
    }

    case "ad-spend": {
      const [is, prevIs, adAccount, entries] = await Promise.all([
        getIncomeStatement(prisma, companyId, period, period),
        getIncomeStatement(prisma, companyId, prev, prev),
        prisma.accountChart.findFirst({
          where: { companyId, code: "6202" },
          select: { code: true, name: true, isActive: true },
        }),
        getEntriesByPeriod(prisma, companyId, period, period),
      ]);
      const adRow = is.rows.find((r) => r.code === "6202");
      const prevAdRow = prevIs.rows.find((r) => r.code === "6202");
      const adEntries = entries
        .filter((e) => e.status === "POSTED")
        .map((e) => {
          const adLines = e.lines.filter((l) => l.accountCode === "6202");
          if (adLines.length === 0) return null;
          const amount = adLines.reduce(
            (s, l) => s.plus(l.debit).minus(l.credit),
            ZERO,
          );
          return {
            entryNo: e.entryNo,
            entryDate: e.entryDate.toISOString().slice(0, 10),
            description: e.description,
            amount: amount.toFixed(2),
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

      return buildAdSpendView({
        company,
        period,
        generatedAt,
        account: adAccount && adAccount.isActive ? { code: adAccount.code, name: adAccount.name } : null,
        adSpend: (adRow?.amount ?? ZERO).toFixed(2),
        revenue: is.revenue.toFixed(2),
        previousSpend: (prevAdRow?.amount ?? ZERO).toFixed(2),
        entries: adEntries,
      });
    }

    case "cost-reduction": {
      const [is, prevIs] = await Promise.all([
        getIncomeStatement(prisma, companyId, period, period),
        getIncomeStatement(prisma, companyId, prev, prev),
      ]);
      const currentRows = is.rows.filter((r) => r.type === "EXPENSE");
      const prevMap = new Map(
        prevIs.rows.filter((r) => r.type === "EXPENSE").map((r) => [r.code, r.amount]),
      );
      return buildCostReductionView({
        company,
        period,
        generatedAt,
        rows: currentRows.map((r) => ({
          code: r.code,
          name: r.name,
          current: r.amount.toFixed(2),
          previous: (prevMap.get(r.code) ?? ZERO).toFixed(2),
        })),
      });
    }

    case "profitability": {
      const is = await getIncomeStatement(prisma, companyId, period, period);
      return buildProfitabilityView({
        company,
        period,
        generatedAt,
        rows: is.rows
          .filter((r) => r.type === "REVENUE")
          .map((r) => ({ code: r.code, name: r.name, revenue: r.amount.toFixed(2) })),
        cogsRows: is.rows
          .filter((r) => r.type === "COGS")
          .map((r) => ({ code: r.code, name: r.name, amount: r.amount.toFixed(2) })),
      });
    }

    case "automation-efficiency": {
      const dateRange = { gte: start, lt: end };
      const [
        statusGroups,
        integrationDocuments,
        tradeDocuments,
        tradeDocumentPdfs,
        reportPdfs,
        auditEvents,
        activeUsers,
      ] = await Promise.all([
        prisma.journalEntry.groupBy({
          by: ["status"],
          where: { companyId, entryDate: dateRange },
          _count: { _all: true },
        }),
        prisma.integrationDocument.count({
          where: { companyId, createdAt: dateRange },
        }),
        prisma.tradeDocument.count({
          where: { companyId, issueDate: dateRange },
        }),
        prisma.tradeDocument.count({
          where: { companyId, issueDate: dateRange, pdfSha256: { not: null } },
        }),
        prisma.auditLog.count({
          where: { companyId, action: "REPORT_PDF_GENERATE", createdAt: dateRange },
        }),
        prisma.auditLog.count({
          where: { companyId, createdAt: dateRange },
        }),
        prisma.userCompany.count({ where: { companyId } }),
      ]);
      const posted = statusGroups.find((g) => g.status === "POSTED")?._count._all ?? 0;
      const voided = statusGroups.find((g) => g.status === "VOID")?._count._all ?? 0;
      return buildAutomationEfficiencyView({
        company,
        period,
        generatedAt,
        stats: {
          journalEntries: posted + voided,
          postedEntries: posted,
          voidEntries: voided,
          integrationDocuments,
          tradeDocuments,
          tradeDocumentPdfs,
          reportPdfs,
          auditEvents,
          activeUsers,
        },
      });
    }

    case "company-workflow": {
      const dateRange = { gte: start, lt: end };
      const [memberships, locks, approvalGroups, auditGroups, recentAudit] = await Promise.all([
        prisma.userCompany.findMany({
          where: { companyId },
          include: { user: { select: { name: true, email: true, isFrozen: true } } },
          orderBy: { id: "asc" },
        }),
        prisma.periodLock.findMany({
          where: { companyId },
          orderBy: { period: "asc" },
        }),
        prisma.integrationApproval.groupBy({
          by: ["status"],
          where: { companyId },
          _count: { _all: true },
        }),
        prisma.auditLog.groupBy({
          by: ["action"],
          where: { companyId, createdAt: dateRange },
          _count: { _all: true },
        }),
        prisma.auditLog.findMany({
          where: { companyId },
          orderBy: { createdAt: "desc" },
          take: 10,
          include: { user: { select: { name: true, email: true } } },
        }),
      ]);
      const approvalCount = (s: string) =>
        approvalGroups.find((g) => g.status === s)?._count._all ?? 0;
      return buildCompanyWorkflowView({
        company,
        period,
        generatedAt,
        users: memberships.map((m) => ({
          name: m.user.name ?? "",
          email: m.user.email,
          role: m.role,
          isFrozen: m.user.isFrozen,
        })),
        locks: locks.map((l) => ({
          period: l.period,
          note: l.note,
          lockedAt: l.createdAt.toISOString(),
        })),
        approvals: {
          pending: approvalCount("PENDING"),
          approved: approvalCount("APPROVED"),
          rejected: approvalCount("REJECTED"),
        },
        auditByAction: auditGroups
          .map((g) => ({ action: g.action, count: g._count._all }))
          .sort((a, b) => b.count - a.count),
        recentAudit: recentAudit.map((a) => ({
          createdAt: a.createdAt.toISOString(),
          action: a.action,
          entity: a.entity,
          userName: a.user?.name ?? a.user?.email ?? "-",
        })),
      });
    }
  }
}

export async function generateReportPdf(
  input: GenerateReportPdfInput,
): Promise<ReportPdfResult> {
  if (!(REPORT_TYPES as readonly string[]).includes(input.type)) {
    throw new ReportPdfError(
      "VALIDATION",
      `不支援的報告類型：${input.type}（可用：${REPORT_TYPES.join(", ")}）`,
    );
  }
  if (!PERIOD_RE.test(input.period)) {
    throw new ReportPdfError("VALIDATION", "period 格式應為 YYYY-MM");
  }

  const company = await prisma.company.findUnique({
    where: { id: input.companyId },
    select: { name: true, code: true },
  });
  if (!company) throw new ReportPdfError("NOT_FOUND", "找不到公司");

  const view = await buildView({
    company,
    companyId: input.companyId,
    type: input.type,
    period: input.period,
    selectedEntryIds: input.selectedEntryIds,
  });

  const html = renderReportHtml(view);
  const buffer = await renderHtmlToPdf(html);
  const sha256 = sha256Buffer(buffer);
  const meta = REPORT_META[input.type];
  const filename = `${company.code}-report-${input.type}-${input.period}.pdf`;
  const archived = await archivePdf({
    companyCode: company.code,
    category: "reports",
    filename,
    buffer,
  });

  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.userId,
      action: "REPORT_PDF_GENERATE",
      entity: "Report",
      entityId: `${input.type}:${input.period}`,
      details: {
        type: input.type,
        period: input.period,
        ecst: meta.ecst,
        filename,
        sha256,
        sizeBytes: buffer.length,
        pdfPath: archived.pdfPath,
        archiveMode: archived.mode,
      },
      ip: input.ip ?? null,
    },
  });

  return {
    type: input.type,
    period: input.period,
    title: meta.title,
    ecst: meta.ecst,
    filename,
    sha256,
    sizeBytes: buffer.length,
    pdfPath: archived.pdfPath,
    archiveMode: archived.mode,
    buffer,
  };
}
