/**
 * T1 貿易文件 tRPC router（報價／發票／收據／月結對帳單）
 *  - 建立 / 發出 / 作廢 / 列表 / 查詢 / 取 PDF
 *  - 作廢只限 ADMIN／OWNER（admin procedure，service 亦會再檢查 DB 角色）
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router } from "@/server/trpc/init";
import { authed, admin } from "@/server/trpc/procedures";
import {
  createTradeDocument,
  getTradeDocument,
  getTradeDocumentPdf,
  issueTradeDocument,
  listTradeDocuments,
  voidTradeDocument,
  TradeDocumentError,
} from "@/server/services/trade-documents";

const DOC_TYPE = z.enum(["QUOTE", "INVOICE", "RECEIPT", "STATEMENT"]);
const DOC_STATUS = z.enum(["DRAFT", "ISSUED", "ACCEPTED", "PAID", "VOID"]);
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式應為 YYYY-MM-DD");

const lineSchema = z.object({
  description: z.string().min(1).max(500),
  qty: z.union([z.string(), z.number()]),
  unit: z.string().max(50).nullable().optional(),
  unitPrice: z.union([z.string(), z.number()]),
  amount: z.union([z.string(), z.number()]).nullable().optional(),
});

const installmentsSchema = z.union([
  z
    .array(
      z.object({
        dueDate: DATE,
        amount: z.union([z.string(), z.number()]),
      }),
    )
    .max(120),
  z.object({
    count: z.number().int().min(1).max(120),
    firstDueDate: DATE.optional(),
    intervalMonths: z.number().int().min(1).max(12).optional(),
    amounts: z.array(z.union([z.string(), z.number()])).max(120).optional(),
  }),
]);

function mapError(e: unknown): never {
  if (e instanceof TradeDocumentError) {
    if (e.code === "NOT_FOUND") throw new TRPCError({ code: "NOT_FOUND", message: e.message });
    if (e.code === "FORBIDDEN") throw new TRPCError({ code: "FORBIDDEN", message: e.message });
    if (e.code === "CONFLICT" || e.code === "PERIOD_CLOSED" || e.code === "INVALID_STATUS") {
      throw new TRPCError({ code: "CONFLICT", message: e.message });
    }
    throw new TRPCError({ code: "BAD_REQUEST", message: e.message });
  }
  throw e;
}

export const tradeDocumentRouter = router({
  list: authed
    .input(
      z.object({
        docType: DOC_TYPE.optional(),
        status: DOC_STATUS.optional(),
        partyId: z.string().optional(),
        fromDate: DATE.optional(),
        toDate: DATE.optional(),
        limit: z.number().int().min(1).max(500).default(100),
      }),
    )
    .query(async ({ ctx, input }) => {
      const companyId = ctx.session.activeCompanyId;
      if (!companyId) throw new TRPCError({ code: "FORBIDDEN", message: "尚未選擇公司" });
      try {
        const documents = await listTradeDocuments({ companyId, ...input });
        return { documents };
      } catch (e) {
        mapError(e);
      }
    }),

  get: authed
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      const companyId = ctx.session.activeCompanyId;
      if (!companyId) throw new TRPCError({ code: "FORBIDDEN", message: "尚未選擇公司" });
      try {
        const document = await getTradeDocument({ companyId, documentId: input.id });
        return { document };
      } catch (e) {
        mapError(e);
      }
    }),

  create: authed
    .input(
      z.object({
        docType: DOC_TYPE,
        partyId: z.string().min(1),
        issueDate: DATE,
        dueDate: DATE.nullable().optional(),
        currency: z.string().max(3).optional(),
        discount: z.union([z.string(), z.number()]).optional(),
        lines: z.array(lineSchema).max(200).default([]),
        notes: z.string().max(5000).nullable().optional(),
        terms: z.string().max(5000).nullable().optional(),
        installments: installmentsSchema.optional(),
        revenueAccountCode: z.string().regex(/^\d{4}$/).nullable().optional(),
        sourceSystem: z.string().max(50).nullable().optional(),
        sourceId: z.string().max(200).nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const companyId = ctx.session.activeCompanyId;
      if (!companyId) throw new TRPCError({ code: "FORBIDDEN", message: "尚未選擇公司" });
      try {
        const document = await createTradeDocument({
          companyId,
          userId: ctx.session.user.id,
          ...input,
          ip: ctx.ip,
        });
        return { document };
      } catch (e) {
        mapError(e);
      }
    }),

  issue: authed
    .input(
      z.object({
        id: z.string(),
        bankAccountCode: z.enum(["1101", "1102"]).optional(),
        applyToDocumentId: z.string().nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const companyId = ctx.session.activeCompanyId;
      if (!companyId) throw new TRPCError({ code: "FORBIDDEN", message: "尚未選擇公司" });
      try {
        return await issueTradeDocument({
          companyId,
          userId: ctx.session.user.id,
          documentId: input.id,
          bankAccountCode: input.bankAccountCode,
          applyToDocumentId: input.applyToDocumentId,
          ip: ctx.ip,
        });
      } catch (e) {
        mapError(e);
      }
    }),

  void: admin
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      try {
        const result = await voidTradeDocument({
          companyId: ctx.session.activeCompanyId!,
          userId: ctx.session.user.id,
          documentId: input.id,
          ip: ctx.ip,
        });
        return { ok: true, alreadyVoid: result.alreadyVoid, document: result.document };
      } catch (e) {
        mapError(e);
      }
    }),

  pdf: authed
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      const companyId = ctx.session.activeCompanyId;
      if (!companyId) throw new TRPCError({ code: "FORBIDDEN", message: "尚未選擇公司" });
      try {
        const result = await getTradeDocumentPdf({ companyId, documentId: input.id });
        return {
          documentId: result.document.id,
          docNo: result.document.docNo,
          filename: result.filename,
          sha256: result.sha256,
          sizeBytes: result.sizeBytes,
          pdfBase64: result.buffer.toString("base64"),
        };
      } catch (e) {
        mapError(e);
      }
    }),
});
