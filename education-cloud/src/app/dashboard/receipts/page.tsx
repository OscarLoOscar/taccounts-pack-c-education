import { ReceiptsManager } from "@/components/education/receipts-manager";

export const metadata = { title: "🧾 收據核對 — 教育中心會計系統" };

export default function Page() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">🧾 收據核對</h1>
      <ReceiptsManager />
    </div>
  );
}
