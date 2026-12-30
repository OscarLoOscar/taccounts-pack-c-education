import { connection } from "next/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { auth } from "@/auth";
import { prisma } from "@/server/db";
import { getFirstUser } from "@/server/first-user-account";
import { SetupAccountsForm } from "@/components/setup-accounts-form";

export const metadata = { title: "⚙️ 幫人開帳號 — 教育中心會計系統" };
export const instant = false;

export default async function SetupAccountsPage() {
  await connection();
  // 系統未安裝（0 用戶）→ 去返 /setup
  const userCount = await prisma.user.count();
  if (userCount === 0) redirect("/setup");

  // 未登入 → 去登入頁
  const session = await auth();
  if (!session?.user?.id) redirect("/login?callbackUrl=%2Fsetup%2Faccounts");

  // 只有系統最早建立嘅用戶（/setup 建立嘅老闆）可以用；其他 OWNER/ADMIN 一律拒絕
  const firstUser = await getFirstUser();
  if (!firstUser || firstUser.id !== session.user.id) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-slate-100 px-4 py-8">
        <div className="w-full max-w-md bg-white rounded-2xl shadow-sm border border-slate-200 p-8 space-y-4 text-center">
          <h1 className="text-2xl font-bold text-slate-900">⚙️ 幫人開帳號</h1>
          <p className="text-sm text-red-600 font-medium">
            ⛔ 只有第一個用戶（系統安裝老闆）可以幫人開帳號
          </p>
          <Link
            href="/dashboard"
            className="inline-block rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            🏠 返回主頁
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen flex items-center justify-center bg-slate-100 px-4 py-8">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-sm border border-slate-200 p-8">
        <h1 className="text-2xl font-bold text-slate-900 mb-4">⚙️ 幫人開帳號</h1>
        <SetupAccountsForm />
      </div>
    </main>
  );
}
