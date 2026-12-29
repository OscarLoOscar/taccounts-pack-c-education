import { AttendanceManager } from "@/components/education/attendance-manager";

export const metadata = { title: "🗓️ 點名同補堂 — 教育中心會計系統" };

export default function Page() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">🗓️ 點名同補堂</h1>
      <AttendanceManager />
    </div>
  );
}
