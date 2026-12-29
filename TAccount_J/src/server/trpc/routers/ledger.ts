/**
 * 高效總帳與報表 router（Phase 4）
 * 效能鐵律：試算表/資產負債表/損益表基於 account_period_balances 快照，
 * 絕不對 journal_lines 全表 SUM()。查詢成本 = O(帳戶數)，與分錄總量無關。
 * 共用查詢已抽至 src/server/ledger-queries.ts（tRPC 與 T0 報告 PDF 共用）。
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router } from "@/server/trpc/init";
import { authed } from "@/server/trpc/procedures";
import { periodOf } from "@/server/accounting";
import {
  getBalanceSheet,
  getCashFlow,
  getEntriesByPeriod,
  getIncomeStatement,
  getTAccount,
  getTrialBalance,
  verifyCompanyChain,
} from "@/server/ledger-queries";

const PERIOD_RE = /^\d{4}-\d{2}$/;

export const ledgerRouter = router({
  /** 試算表：截至指定期別的全帳戶結餘 */
  trialBalance: authed
    .input(z.object({ period: z.string().regex(PERIOD_RE).optional() }))
    .query(async ({ ctx, input }) => {
      const companyId = ctx.session.activeCompanyId;
      if (!companyId) throw new TRPCError({ code: "FORBIDDEN", message: "尚未選擇公司" });
      const period = input.period ?? periodOf(new Date());
      return getTrialBalance(ctx.prisma, companyId, period);
    }),

  /** 逐筆交易明細（試算表頁）：日期範圍內全部分錄（VOID 由前端標示並排除於合計） */
  entriesByPeriod: authed
    .input(z.object({
      startPeriod: z.string().regex(PERIOD_RE),
      endPeriod: z.string().regex(PERIOD_RE),
    }))
    .query(async ({ ctx, input }) => {
      const companyId = ctx.session.activeCompanyId;
      if (!companyId) throw new TRPCError({ code: "FORBIDDEN", message: "尚未選擇公司" });
      const entries = await getEntriesByPeriod(
        ctx.prisma,
        companyId,
        input.startPeriod,
        input.endPeriod,
      );
      return { startPeriod: input.startPeriod, endPeriod: input.endPeriod, entries };
    }),

  /** 資產負債表（快照直讀；含會計恆等式驗證） */
  balanceSheet: authed
    .input(z.object({ period: z.string().regex(PERIOD_RE).optional() }))
    .query(async ({ ctx, input }) => {
      const companyId = ctx.session.activeCompanyId;
      if (!companyId) throw new TRPCError({ code: "FORBIDDEN", message: "尚未選擇公司" });
      const period = input.period ?? periodOf(new Date());
      return getBalanceSheet(ctx.prisma, companyId, period);
    }),

  /** 損益表：本期異動 = 期末快照 − 期初快照（支援日期範圍） */
  incomeStatement: authed
    .input(z.object({
      startPeriod: z.string().regex(PERIOD_RE),
      endPeriod: z.string().regex(PERIOD_RE),
    }))
    .query(async ({ ctx, input }) => {
      const companyId = ctx.session.activeCompanyId;
      if (!companyId) throw new TRPCError({ code: "FORBIDDEN", message: "尚未選擇公司" });
      return getIncomeStatement(ctx.prisma, companyId, input.startPeriod, input.endPeriod);
    }),

  /** 現金流量表（直接法）：日期範圍內含現金科目的 POSTED 分錄。 */
  cashFlow: authed
    .input(z.object({
      startPeriod: z.string().regex(PERIOD_RE),
      endPeriod: z.string().regex(PERIOD_RE),
    }))
    .query(async ({ ctx, input }) => {
      const companyId = ctx.session.activeCompanyId;
      if (!companyId) throw new TRPCError({ code: "FORBIDDEN", message: "尚未選擇公司" });
      return getCashFlow(ctx.prisma, companyId, input.startPeriod, input.endPeriod);
    }),

  /** T Account 對數：單一科目在某期別範圍內的逐筆借貸明細 */
  tAccount: authed
    .input(z.object({
      accountCode: z.string(),
      startPeriod: z.string().regex(PERIOD_RE),
      endPeriod: z.string().regex(PERIOD_RE),
    }))
    .query(async ({ ctx, input }) => {
      const companyId = ctx.session.activeCompanyId;
      if (!companyId) throw new TRPCError({ code: "FORBIDDEN", message: "尚未選擇公司" });
      const result = await getTAccount(
        ctx.prisma,
        companyId,
        input.accountCode,
        input.startPeriod,
        input.endPeriod,
      );
      if (!result) throw new TRPCError({ code: "NOT_FOUND", message: "科目不存在" });
      return result;
    }),

  /** Hash 鏈完整性校驗（隨時檢查歷史分錄是否遭竄改） */
  verifyChain: authed.query(async ({ ctx }) => {
    const companyId = ctx.session.activeCompanyId;
    if (!companyId) throw new TRPCError({ code: "FORBIDDEN", message: "尚未選擇公司" });
    return verifyCompanyChain(ctx.prisma, companyId);
  }),
});
