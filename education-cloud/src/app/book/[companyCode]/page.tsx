import { connection } from "next/server";
import Link from "next/link";
import { getPublicBookingInfo } from "@/server/services/education-booking";
import { PublicBookingForm } from "@/components/education/public-booking-form";

export const metadata = { title: "📅 網上課程預約 — 教育中心" };
export const instant = false;

export default async function PublicBookingPage({
  params,
}: {
  params: Promise<{ companyCode: string }>;
}) {
  await connection();
  const { companyCode } = await params;
  const info = await getPublicBookingInfo(companyCode);

  if (!info) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-100 px-4 py-8">
        <div className="w-full max-w-md space-y-4 rounded-2xl border border-slate-200 bg-white p-8 text-center">
          <h1 className="text-xl font-bold text-slate-900">📅 網上課程預約</h1>
          <p className="text-sm text-red-600">⛔ 找不到呢間教育中心（代碼：{companyCode}）</p>
          <Link href="/login" className="inline-block text-sm text-blue-600 hover:underline">
            🔐 前往職員登入
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 px-4 py-8">
      <div className="w-full max-w-xl rounded-2xl border border-slate-200 bg-white p-6 sm:p-8">
        <div className="mb-5 text-center">
          <h1 className="text-2xl font-bold text-slate-900">📅 網上課程預約</h1>
          <p className="mt-1 text-sm text-slate-500">
            🏫 {info.company.name}（{info.company.code}）
          </p>
        </div>
        <PublicBookingForm
          companyCode={info.company.code}
          companyName={info.company.name}
          courses={info.courses}
        />
      </div>
    </main>
  );
}
