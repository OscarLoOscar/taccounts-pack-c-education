import { StudentsManager } from "@/components/education/students-manager";

export const metadata = { title: "🎓 學生管理 — 教育中心會計系統" };

export default function Page() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">🎓 學生管理</h1>
      <StudentsManager />
    </div>
  );
}
