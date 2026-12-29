import { TutorsManager } from "@/components/education/tutors-manager";

export const metadata = { title: "🧑‍🏫 導師管理 — 教育中心會計系統" };

export default function Page() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">🧑‍🏫 導師管理</h1>
      <TutorsManager />
    </div>
  );
}
