/**
 * 導師 App（tokenised tutor link）— #100 導師 App
 * 對外公開路由（唔經 /dashboard 登入），只接受有效導師 token；
 * token 無效／過期／撤銷一律顯示同一錯誤頁。
 */
import { connection } from "next/server";
import { buildTutorPortalData, type TutorPortalData } from "@/server/services/education";
import { TutorApp } from "@/components/education/tutor-app";

export const metadata = { title: "🧑‍🏫 導師 App — 教育中心會計系統" };
export const instant = false; // 依賴路由 params 與 DB 查詢

export default async function TutorAppPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ tab?: string; month?: string }>;
}) {
  await connection();
  const { token } = await params;
  const sp = await searchParams;

  let data: TutorPortalData | null = null;
  try {
    data = await buildTutorPortalData({ token, month: sp.month ?? null });
  } catch {
    data = null;
  }

  if (!data) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-100 px-4">
        <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
          <h1 className="text-lg font-bold text-slate-900">⚠️ 導師連結無效或已失效</h1>
          <p className="mt-2 text-sm text-slate-600">請向教育中心索取新嘅導師連結。</p>
        </div>
      </main>
    );
  }

  return <TutorApp token={token} data={data} initialTab={sp.tab} />;
}
