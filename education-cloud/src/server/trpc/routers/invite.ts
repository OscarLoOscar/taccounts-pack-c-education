/**
 * Admin/OWNER 邀請制 router（ADMIN 或 OWNER 可用）
 *  - 指定 email：傳統邀請連結（對方必須用該電郵接受）
 *  - 唔填 email：開放式「自動 Token」邀請（對方自己填電郵開帳號）
 * 邀請連結只回傳一次（token 以 SHA-256 hash 存 DB，無法事後重建）。
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router } from "@/server/trpc/init";
import { admin } from "@/server/trpc/procedures";
import { createInvitation } from "@/server/invite";
import { Role } from "@/generated/prisma/enums";

// 安全：唔可以邀請 OWNER（防止權限提升）；OWNER 由系統安裝／OWNER 控管
const roleEnum = z.enum([Role.ADMIN, Role.ACCOUNTANT, Role.VIEWER]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const inviteRouter = router({
  create: admin
    .input(
      z.object({
        // 省略／null／空字串 = 開放式自動 Token（對方自己填電郵）
        email: z.string().optional().nullable(),
        role: roleEnum,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const email = input.email?.trim() ? input.email.trim().toLowerCase() : null;
      if (email && (email.length > 254 || !EMAIL_RE.test(email))) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "電郵格式錯誤" });
      }
      try {
        const { token } = await createInvitation({
          companyId: ctx.session.activeCompanyId,
          email,
          role: input.role,
          invitedById: ctx.session.user.id,
          ip: ctx.ip,
        });
        // 僅此一次回傳完整 token；DB 只存 hash
        return {
          link: `/invite/${token}`,
          token,
          mode: email ? ("email" as const) : ("open" as const),
        };
      } catch (e) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: e instanceof Error ? e.message : "建立邀請失敗",
        });
      }
    }),

  list: admin.query(async ({ ctx }) => {
    return ctx.prisma.invitation.findMany({
      where: { companyId: ctx.session.activeCompanyId },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        email: true,
        role: true,
        expiresAt: true,
        acceptedAt: true,
        createdAt: true,
        inviter: { select: { name: true, email: true } },
      },
    });
  }),
});
