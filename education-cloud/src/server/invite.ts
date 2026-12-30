/**
 * Admin 邀請制（鐵律：無公開註冊）
 *  - Token 由伺服器 HMAC-SHA256 簽署（payload 含邀請 id、email、到期時間）
 *  - 資料庫只存 token 的 SHA-256（DB 洩漏也無法偽造/重放連結）
 *  - 驗證時先驗簽章與時效，再查 DB 狀態（未接受、未過期）
 */
import { createHash, createHmac, randomUUID } from "node:crypto";
import { prisma } from "@/server/db";
import type { Role } from "@/generated/prisma/enums";

const SECRET = () => {
  const s = process.env.INVITE_SECRET;
  if (!s) throw new Error("缺少 INVITE_SECRET 環境變數");
  return s;
};

export type InvitePayload = {
  id: string;
  email: string;
  exp: number; // epoch ms
};

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString("base64url");
}

export function signInviteToken(p: InvitePayload): string {
  const body = b64url(JSON.stringify(p));
  const sig = createHmac("sha256", SECRET()).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyInviteToken(token: string): InvitePayload | null {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", SECRET()).update(body).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  // timing-safe 比較，防簽章側信道
  if (a.length !== b.length) return null;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  if (diff !== 0) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as InvitePayload;
    if (Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * ADMIN/OWNER 建立邀請，回傳僅此一次可用的邀請連結
 *  - 指定 email：舊有流程（對方必須用該電郵接受）
 *  - email 省略／null：開放式「自動 Token」（對方接受時自己填電郵）
 */
export async function createInvitation(input: {
  companyId: string;
  email?: string | null;
  role: Role;
  invitedById: string;
  ip?: string | null;
}): Promise<{ token: string; expiresAt: Date }> {
  // 安全：邀請功能唔可以建立 OWNER（防權限提升）
  if (input.role === "OWNER") throw new Error("不可邀請 OWNER");
  const email = input.email?.trim() ? input.email.trim().toLowerCase() : null;
  if (email) {
    const existing = await prisma.userCompany.findFirst({
      where: { companyId: input.companyId, user: { email } },
    });
    if (existing) throw new Error("該使用者已是本公司的成員");
  }

  const invitation = await prisma.invitation.create({
    data: {
      email, // null = 開放式自動 Token 邀請
      companyId: input.companyId,
      role: input.role,
      tokenHash: "pending", // 先佔位，簽完 token 再回填
      expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000), // 7 天有效
      invitedBy: input.invitedById,
    },
  });

  const token = signInviteToken({
    id: invitation.id,
    email: email ?? "",
    exp: invitation.expiresAt.getTime(),
  });
  await prisma.invitation.update({
    where: { id: invitation.id },
    data: { tokenHash: hashToken(token) },
  });

  await prisma.auditLog.create({
    data: {
      companyId: input.companyId,
      userId: input.invitedById,
      action: "INVITE_CREATE",
      entity: "Invitation",
      entityId: invitation.id,
      details: email ? { email, role: input.role } : { email: null, open: true, role: input.role },
      ip: input.ip,
    },
  });

  return { token, expiresAt: invitation.expiresAt };
}

export type InviteCheck =
  | {
      ok: true;
      /** null = 開放式自動 Token（對方自己填電郵） */
      email: string | null;
      companyName: string;
      companyId: string;
      role: Role;
      userExists: boolean;
      invitationId: string;
    }
  | { ok: false; reason: "INVALID" | "EXPIRED" | "ACCEPTED" };

/** 驗證邀請（供 /invite/[token] 頁面與 accept API 使用） */
export async function checkInvitation(token: string): Promise<InviteCheck> {
  const payload = verifyInviteToken(token);
  if (!payload) return { ok: false, reason: "INVALID" };

  const invitation = await prisma.invitation.findUnique({
    where: { id: payload.id },
    include: { company: { select: { name: true } } },
  });
  if (!invitation) return { ok: false, reason: "INVALID" };
  if (
    payload.id !== invitation.id ||
    payload.email.toLowerCase() !== (invitation.email ?? "").toLowerCase()
  ) {
    return { ok: false, reason: "INVALID" };
  }
  if (hashToken(token) !== invitation.tokenHash) return { ok: false, reason: "INVALID" };
  if (invitation.expiresAt.getTime() < Date.now()) return { ok: false, reason: "EXPIRED" };
  if (invitation.acceptedAt) return { ok: false, reason: "ACCEPTED" };

  // 開放式邀請：唔按電郵查用戶，對方接受時自己填電郵
  if (invitation.email === null) {
    return {
      ok: true,
      email: null,
      companyName: invitation.company.name,
      companyId: invitation.companyId,
      role: invitation.role,
      userExists: false,
      invitationId: invitation.id,
    };
  }

  const user = await prisma.user.findUnique({ where: { email: invitation.email } });
  return {
    ok: true,
    email: invitation.email,
    companyName: invitation.company.name,
    companyId: invitation.companyId,
    role: invitation.role,
    userExists: !!user,
    invitationId: invitation.id,
  };
}

/** 接受邀請：原子搶佔 acceptedAt + 綁定使用者與公司（防並發重放） */
export async function acceptInvitation(
  invitationId: string,
  userId: string,
  ip?: string | null,
  userEmail?: string | null,
): Promise<{ companyId: string; role: Role }> {
  return prisma.$transaction(async (tx) => {
    const invitation = await tx.invitation.findUniqueOrThrow({
      where: { id: invitationId },
    });
    // 開放式邀請（email === null）：接受者必須有電郵；指定電郵邀請：必須完全相符
    if (invitation.email === null) {
      if (!userEmail || !userEmail.trim()) throw new Error("邀請電郵不符");
    } else if (!userEmail || invitation.email.toLowerCase() !== userEmail.toLowerCase()) {
      throw new Error("邀請電郵不符");
    }
    if (invitation.acceptedAt) throw new Error("邀請已被使用");
    if (invitation.expiresAt.getTime() < Date.now()) throw new Error("邀請已過期");

    // 樂觀鎖：只有未接受嘅邀請可以轉 acceptedAt，防並發雙重接受
    const claimed = await tx.invitation.updateMany({
      where: { id: invitationId, acceptedAt: null },
      data: { acceptedAt: new Date() },
    });
    if (claimed.count !== 1) throw new Error("邀請已被使用");

    const existing = await tx.userCompany.findUnique({
      where: { userId_companyId: { userId, companyId: invitation.companyId } },
    });
    if (!existing) {
      await tx.userCompany.create({
        data: { userId, companyId: invitation.companyId, role: invitation.role },
      });
    }
    await tx.auditLog.create({
      data: {
        companyId: invitation.companyId,
        userId,
        action: "INVITE_ACCEPT",
        entity: "Invitation",
        entityId: invitationId,
        details: { email: userEmail ?? invitation.email, role: invitation.role },
        ip,
      },
    });
    return { companyId: invitation.companyId, role: invitation.role };
  });
}
