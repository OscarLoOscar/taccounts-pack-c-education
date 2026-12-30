import { NotificationsManager } from "@/components/education/notifications-manager";

export const metadata = { title: "🔔 通知 — 教育中心會計系統" };

export default function Page() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">🔔 通知</h1>
      <NotificationsManager />
    </div>
  );
}
