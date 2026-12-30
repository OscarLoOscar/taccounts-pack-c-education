/**
 * 家長 Portal（tokenised parent link）— #100 家長網站
 * 對外公開路由（唔經 /dashboard 登入），只接受有效家長 token；
 * token 無效／過期／撤銷一律顯示同一錯誤頁。
 */
import { connection } from "next/server";
import { buildParentPortalData, type ParentPortalData } from "@/server/services/education";
import { ParentPortal } from "@/components/education/parent-portal";

export const metadata = { title: "🎓 家長專區 — 教育中心會計系統" };
export const instant = false; // 依賴路由 params 與 DB 查詢

export default async function ParentPortalPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ tab?: string; month?: string }>;
}) {
  await connection();
  const { token } = await params;
  const sp = await searchParams;

  let data: ParentPortalData | null = null;
  try {
    data = await buildParentPortalData({ token, month: sp.month ?? null });
  } catch {
    data = null;
  }

  if (!data) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-100 px-4">
        <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
          <h1 className="text-lg font-bold text-slate-900">⚠️ 家長連結無效或已失效</h1>
          <p className="mt-2 text-sm text-slate-600">請向教育中心索取新嘅家長連結。</p>
        </div>
      </main>
    );
  }

  return <ParentPortal token={token} data={data} initialTab={sp.tab} />;
}
