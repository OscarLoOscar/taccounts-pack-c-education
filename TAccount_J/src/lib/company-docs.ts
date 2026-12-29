import { prisma } from "@/server/db";

/** Safe relative path: no absolute, no traversal. Returns "" for root. */
export function safeRelPath(raw: string | null | undefined): string | null {
  const p = String(raw ?? "").replace(/^\/+|\/+$/g, "");
  if (!p) return "";
  if (p.includes("\0") || p.includes("\\")) return null;
  const parts = p.split("/").filter(Boolean);
  if (parts.some((part) => part === "." || part === "..")) return null;
  return parts.join("/");
}

export function safeFileName(name: string): string {
  return name.replace(/[/\\\0]/g, "_").replace(/^\.+/, "_").slice(0, 180) || "file";
}

/** All web-visible company documents live under companies/<companyCode>. */
export function companyDocsRoot(companyCode: string): string {
  return `companies/${companyCode}`;
}

export function companyDocsPath(companyCode: string, rel: string): string {
  const clean = rel.replace(/^\/+|\/+$/g, "");
  return clean
    ? `${companyDocsRoot(companyCode)}/${clean}`
    : companyDocsRoot(companyCode);
}

/** 只可睇（VIEWER）唔可以上傳／改名／刪除公司單據 */
export function canWriteCompanyDocs(role: string): boolean {
  return role === "OWNER" || role === "ADMIN" || role === "ACCOUNTANT";
}

export async function companyForSession(session: {
  activeCompanyId?: string | null;
  user?: { id?: string | null } | null;
} | null): Promise<{
  userId: string;
  companyId: string;
  companyCode: string;
  role: "OWNER" | "ADMIN" | "ACCOUNTANT" | "VIEWER";
} | null> {
  if (!session?.user?.id || !session.activeCompanyId) return null;
  const membership = await prisma.userCompany.findUnique({
    where: {
      userId_companyId: {
        userId: session.user.id,
        companyId: session.activeCompanyId,
      },
    },
    select: {
      role: true,
      user: { select: { isFrozen: true } },
      company: { select: { id: true, code: true } },
    },
  });
  if (!membership || membership.user.isFrozen) return null;
  return {
    userId: session.user.id,
    companyId: membership.company.id,
    companyCode: membership.company.code,
    role: membership.role,
  };
}
