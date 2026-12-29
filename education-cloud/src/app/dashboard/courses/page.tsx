import { CoursesManager } from "@/components/education/courses-manager";

export const metadata = { title: "📚 課程同班別 — 教育中心會計系統" };

export default function Page() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">📚 課程同班別</h1>
      <CoursesManager />
    </div>
  );
}
