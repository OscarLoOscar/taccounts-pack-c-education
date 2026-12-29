import { EnrollmentsManager } from "@/components/education/enrollments-manager";

export const metadata = { title: "📝 報讀管理 — 教育中心會計系統" };

export default function Page() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">📝 報讀管理</h1>
      <EnrollmentsManager />
    </div>
  );
}
