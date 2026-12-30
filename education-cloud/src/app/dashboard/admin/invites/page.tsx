import { connection } from "next/server";
import { auth } from "@/auth";
import { redirect } from "next/navigation";
import Link from "next/link";
import { InvitesManager } from "@/components/invites-manager";
import { getActiveMembership } from "@/server/authz";
import { isFirstUser } from "@/server/first-user-account";

export const metadata = { title: "✉️ 邀請同事 — 教育中心會計系統" };
export const instant = false;

export default async function InvitesPage() {
  await connection(); // Auth.js 初始化含 crypto.getRandomValues，需於請求時渲染
  const session = await auth();
  // 邀請：ADMIN 或 OWNER（老闆）都可以；以 DB 角色為準
  const membership = await getActiveMembership(session);
  if (!membership || (membership.role !== "ADMIN" && membership.role !== "OWNER")) {
    redirect("/dashboard");
  }
  // 只有系統第一個用戶（/setup 建立嘅老闆）先見到「幫人開帳號」入口
  const firstUser = await isFirstUser(session?.user?.id);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold text-slate-900">✉️ 邀請同事</h1>
        {firstUser && (
          <Link
            href="/setup/accounts"
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            ⚙️ 幫人開帳號（/setup/accounts）
          </Link>
        )}
      </div>
      <InvitesManager />
    </div>
  );
}
