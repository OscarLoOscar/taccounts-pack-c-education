import { TimetableView } from "@/components/education/timetable-view";

export const metadata = { title: "📅 月曆堂表 — 教育中心會計系統" };

export default function Page() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">📅 月曆堂表</h1>
      <TimetableView />
    </div>
  );
}
