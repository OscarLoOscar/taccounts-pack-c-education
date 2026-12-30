import { CourseTutorBoard } from "@/components/education/course-tutor-board";

export const metadata = { title: "🧩 課程導師配搭表 — 教育中心會計系統" };

export default function Page() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">🧩 課程導師配搭表</h1>
      <CourseTutorBoard />
    </div>
  );
}
