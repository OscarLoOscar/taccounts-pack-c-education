/**
 * T0 營商智庫報告 PDF tRPC router
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router } from "@/server/trpc/init";
import { authed } from "@/server/trpc/procedures";
import {
  generateReportPdf,
  REPORT_TYPES,
  ReportPdfError,
  type ReportType,
} from "@/server/services/report-pdf";
import { REPORT_META } from "@/server/pdf/report-templates";

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export const reportRouter = router({
  /** 可用報告類型及對應 ECST 題目 */
  types: authed.query(() => {
    return {
      types: REPORT_TYPES.map((type) => ({
        type,
        title: REPORT_META[type].title,
        subtitle: REPORT_META[type].subtitle,
        ecst: REPORT_META[type].ecst,
      })),
    };
  }),

  generatePdf: authed
    .input(
      z.object({
        type: z.enum(REPORT_TYPES),
        period: z.string().regex(PERIOD_RE, "期間格式應為 YYYY-MM"),
        selectedEntryIds: z.array(z.string()).max(50).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const companyId = ctx.session.activeCompanyId;
      if (!companyId) throw new TRPCError({ code: "FORBIDDEN", message: "尚未選擇公司" });
      try {
        const result = await generateReportPdf({
          companyId,
          userId: ctx.session.user.id,
          type: input.type as ReportType,
          period: input.period,
          selectedEntryIds: input.selectedEntryIds,
          ip: ctx.ip,
        });
        return {
          type: result.type,
          period: result.period,
          title: result.title,
          ecst: result.ecst,
          filename: result.filename,
          sha256: result.sha256,
          sizeBytes: result.sizeBytes,
          pdfPath: result.pdfPath,
          archiveMode: result.archiveMode,
          pdfBase64: result.buffer.toString("base64"),
        };
      } catch (e) {
        if (e instanceof ReportPdfError) {
          throw new TRPCError({
            code: e.code === "NOT_FOUND" ? "NOT_FOUND" : "BAD_REQUEST",
            message: e.message,
          });
        }
        throw e;
      }
    }),
});
