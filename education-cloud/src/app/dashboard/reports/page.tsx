import { Reports } from "@/components/reports";

export const metadata = { title: "📊 財務報表 — 教育中心會計系統" };

export default function ReportsPage() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">📊 財務報表</h1>
      <Reports />
    </div>
  );
}
