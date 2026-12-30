/**
 * 「第一個用戶幫人開帳號」（/setup/accounts）
 *  - 只有系統最早建立嘅用戶（即 /setup 建立嘅老闆 OWNER）可以用
 *  - 幫對方直接建立帳號（bcrypt 密碼）＋ 加入自己嘅公司（指定角色，永不可 OWNER）
 *  - 亦可產生開放式 Token 邀請連結（重用 invite.ts）
 *  - 所有建立都寫入 audit_logs（SETUP_ACCOUNT_CREATE）
 */
import bcrypt from "bcryptjs";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/server/db";
import { createInvitation } from "@/server/invite";

export const FIRST_USER_ROLES = ["ADMIN", "ACCOUNTANT", "VIEWER"] as const;
export type FirstUserRole = (typeof FIRST_USER_ROLES)[number];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class FirstUserOnlyError extends Error {}
export class AccountExistsError extends Error {}
export class InvalidAccountInputError extends Error {}

/** 系統最早建立嘅用戶（/setup 建立嘅第一位 OWNER） */
export async function getFirstUser() {
  return prisma.user.findFirst({
    orderBy: { createdAt: "asc" },
    select: { id: true, email: true, name: true },
  });
}

export async function isFirstUser(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false;
  const first = await getFirstUser();
  return !!first && first.id === userId;
}

export function validateNewAccountInput(input: {
  email: unknown;
  name: unknown;
  password: unknown;
  role: unknown;
}): { email: string; name: string; password: string; role: FirstUserRole } {
  const email = String(input.email ?? "").trim().toLowerCase();
  const name = String(input.name ?? "").trim();
  const password = String(input.password ?? "");
  const role = String(input.role ?? "");

  if (email.length > 254 || !EMAIL_RE.test(email)) {
    throw new InvalidAccountInputError("Email 格式錯誤");
  }
  if (!name || name.length > 50) {
    throw new InvalidAccountInputError("請輸入姓名（最多 50 字）");
  }
  if (password.length < 8 || Buffer.byteLength(password, "utf8") > 72) {
    throw new InvalidAccountInputError("密碼需 8 位以上（最多 72 bytes）");
  }
  if (!(FIRST_USER_ROLES as readonly string[]).includes(role)) {
    throw new InvalidAccountInputError("角色只可以揀管理員、會計或只可睇");
  }
  return { email, name, password, role: role as FirstUserRole };
}

async function resolveActorCompanyId(actorUserId: string, requestedCompanyId?: string | null) {
  if (requestedCompanyId) {
    const m = await prisma.userCompany.findUnique({
      where: { userId_companyId: { userId: actorUserId, companyId: requestedCompanyId } },
      select: { companyId: true },
    });
    if (m) return m.companyId;
  }
  const first = await prisma.userCompany.findFirst({
    where: { userId: actorUserId },
    orderBy: { company: { createdAt: "asc" } },
    select: { companyId: true },
  });
  return first?.companyId ?? null;
}

async function assertFirstUser(actorUserId: string) {
  const first = await getFirstUser();
  if (!first || first.id !== actorUserId) {
    throw new FirstUserOnlyError("⛔ 只有第一個用戶（系統安裝老闆）可以幫人開帳號");
  }
}

/** 第一個用戶直接幫對方開帳號 + 加入公司（角色不可為 OWNER） */
export async function createAccountByFirstUser(input: {
  actorUserId: string;
  companyId?: string | null;
  email: unknown;
  name: unknown;
  password: unknown;
  role: unknown;
  ip?: string | null;
}): Promise<{
  userId: string;
  email: string;
  name: string;
  role: FirstUserRole;
  companyId: string;
}> {
  await assertFirstUser(input.actorUserId);
  const { email, name, password, role } = validateNewAccountInput(input);

  const companyId = await resolveActorCompanyId(input.actorUserId, input.companyId);
  if (!companyId) throw new InvalidAccountInputError("搵唔到第一位用戶所屬嘅公司");

  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) throw new AccountExistsError("呢個電郵已經有帳號");

  const passwordHash = await bcrypt.hash(password, 12);
  try {
    return await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email,
          name,
          passwordHash,
          emailVerified: new Date(),
        },
      });
      await tx.userCompany.create({
        data: { userId: user.id, companyId, role },
      });
      await tx.auditLog.create({
        data: {
          companyId,
          userId: input.actorUserId,
          action: "SETUP_ACCOUNT_CREATE",
          entity: "User",
          entityId: user.id,
          details: { email, name, role },
          ip: input.ip,
        },
      });
      return { userId: user.id, email, name, role, companyId };
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      throw new AccountExistsError("呢個電郵已經有帳號");
    }
    throw e;
  }
}

/** 第一個用戶產生開放式 Token 邀請連結（對方自己開連結填電郵開帳號） */
export async function createOpenInviteByFirstUser(input: {
  actorUserId: string;
  companyId?: string | null;
  role: unknown;
  ip?: string | null;
}): Promise<{ token: string; link: string; role: FirstUserRole; expiresAt: Date }> {
  await assertFirstUser(input.actorUserId);
  const role = String(input.role ?? "");
  if (!(FIRST_USER_ROLES as readonly string[]).includes(role)) {
    throw new InvalidAccountInputError("角色只可以揀管理員、會計或只可睇");
  }
  const companyId = await resolveActorCompanyId(input.actorUserId, input.companyId);
  if (!companyId) throw new InvalidAccountInputError("搵唔到第一位用戶所屬嘅公司");

  const { token, expiresAt } = await createInvitation({
    companyId,
    email: null,
    role: role as FirstUserRole,
    invitedById: input.actorUserId,
    ip: input.ip,
  });
  return { token, link: `/invite/${token}`, role: role as FirstUserRole, expiresAt };
}
