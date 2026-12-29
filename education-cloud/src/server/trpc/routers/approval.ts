import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router } from "@/server/trpc/init";
import { admin } from "@/server/trpc/procedures";
import { postEntry, PostingError } from "@/server/services/posting";

const approvalPayloadSchema = z.object({
  sourceEntryId: z.string(),
  entryDate: z.string(),
  description: z.string(),
  sourceType: z.string().nullable().optional(),
  sourceNumber: z.string().nullable().optional(),
  partyId: z.string().nullable().optional(),
  lines: z
    .array(
      z.object({
        accountCode: z.string(),
        debit: z.string(),
        credit: z.string(),
        description: z.string().optional(),
      }),
    )
    .min(2),
});

/** 待批核整合分錄（ADMIN/OWNER）：對應 /api/integration/v1 的 requireApproval 流程 */
export const approvalRouter = router({
  list: admin
    .input(z.object({ status: z.enum(["PENDING", "APPROVED", "REJECTED"]).optional() }).optional())
    .query(async ({ ctx, input }) => {
      const companyId = ctx.session.activeCompanyId;
      if (!companyId) throw new TRPCError({ code: "FORBIDDEN", message: "尚未選擇公司" });
      const rows = await ctx.prisma.integrationApproval.findMany({
        where: { companyId, ...(input?.status ? { status: input.status } : {}) },
        orderBy: { createdAt: "desc" },
        take: 100,
        include: {
          client: { select: { name: true, keyId: true, externalCompanyCode: true } },
        },
      });
      return rows.map((a) => {
        const parsed = approvalPayloadSchema.safeParse(a.payload);
        const payload = parsed.success ? parsed.data : null;
        return {
          id: a.id,
          sourceEntryId: a.sourceEntryId,
          status: a.status,
          clientName: a.client.name ?? a.client.externalCompanyCode ?? a.client.keyId,
          entryDate: payload?.entryDate ?? null,
          description: payload?.description ?? null,
          sourceType: payload?.sourceType ?? null,
          sourceNumber: payload?.sourceNumber ?? null,
          lineCount: payload?.lines.length ?? 0,
          reviewNote: a.reviewNote,
          postedEntryId: a.postedEntryId,
          createdAt: a.createdAt,
          reviewedAt: a.reviewedAt,
        };
      });
    }),
  approve: admin
    .input(z.object({ pendingId: z.string().min(1).max(100), note: z.string().max(200).optional() }))
    .mutation(async ({ ctx, input }) => {
      const companyId = ctx.session.activeCompanyId;
      if (!companyId) throw new TRPCError({ code: "FORBIDDEN", message: "尚未選擇公司" });
      const approval = await ctx.prisma.integrationApproval.findFirst({
        where: { id: input.pendingId, companyId },
      });
      if (!approval) throw new TRPCError({ code: "NOT_FOUND", message: "找不到待批核分錄" });
      if (approval.status !== "PENDING") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "此分錄已經處理" });
      }
      const parsed = approvalPayloadSchema.safeParse(approval.payload);
      if (!parsed.success) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "待批核資料格式錯誤" });
      }
      const payload = parsed.data;

      const claimed = await ctx.prisma.integrationApproval.updateMany({
        where: { id: approval.id, companyId, status: "PENDING" },
        data: {
          status: "APPROVED",
          reviewedById: ctx.session.user.id,
          reviewNote: input.note ?? null,
          reviewedAt: new Date(),
        },
      });
      if (claimed.count !== 1) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "此分錄已經處理" });
      }

      try {
        const result = await postEntry({
          companyId,
          userId: ctx.session.user.id,
          entryDate: payload.entryDate,
          description: payload.description,
          lines: payload.lines,
          ip: ctx.ip,
          source: {
            sourceSystem: "claudecode",
            sourceEntryId: approval.sourceEntryId,
            sourceType: payload.sourceType ?? null,
            sourceNumber: payload.sourceNumber ?? null,
            partyId: payload.partyId ?? null,
          },
        });
        await ctx.prisma.integrationApproval.updateMany({
          where: { id: approval.id, companyId },
          data: { postedEntryId: result.entryId },
        });
        await ctx.prisma.auditLog.create({
          data: {
            companyId,
            userId: ctx.session.user.id,
            action: "INTEGRATION_APPROVAL_APPROVE",
            entity: "IntegrationApproval",
            entityId: approval.id,
            details: {
              sourceEntryId: approval.sourceEntryId,
              postedEntryId: result.entryId,
              entryNo: result.entryNo,
              note: input.note ?? null,
            },
            ip: ctx.ip,
          },
        });
        return result;
      } catch (e) {
        // 入帳失敗（例如期間已鎖定／科目停用）→ 還原為 PENDING，讓管理員修正後再批核
        await ctx.prisma.integrationApproval.updateMany({
          where: { id: approval.id, companyId, status: "APPROVED", postedEntryId: null },
          data: { status: "PENDING", reviewedById: null, reviewedAt: null, reviewNote: null },
        });
        if (e instanceof PostingError) {
          throw new TRPCError({ code: "BAD_REQUEST", message: e.message });
        }
        throw e;
      }
    }),
  reject: admin
    .input(z.object({ pendingId: z.string().min(1).max(100), note: z.string().max(200).optional() }))
    .mutation(async ({ ctx, input }) => {
      const companyId = ctx.session.activeCompanyId;
      if (!companyId) throw new TRPCError({ code: "FORBIDDEN", message: "尚未選擇公司" });
      const approval = await ctx.prisma.integrationApproval.findFirst({
        where: { id: input.pendingId, companyId },
      });
      if (!approval) throw new TRPCError({ code: "NOT_FOUND", message: "找不到待批核分錄" });
      const claimed = await ctx.prisma.integrationApproval.updateMany({
        where: { id: approval.id, companyId, status: "PENDING" },
        data: {
          status: "REJECTED",
          reviewedById: ctx.session.user.id,
          reviewNote: input.note ?? null,
          reviewedAt: new Date(),
        },
      });
      if (claimed.count !== 1) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "此分錄已經處理" });
      }
      await ctx.prisma.auditLog.create({
        data: {
          companyId,
          userId: ctx.session.user.id,
          action: "INTEGRATION_APPROVAL_REJECT",
          entity: "IntegrationApproval",
          entityId: approval.id,
          details: { sourceEntryId: approval.sourceEntryId, note: input.note ?? null },
          ip: ctx.ip,
        },
      });
      return { ok: true };
    }),
});
