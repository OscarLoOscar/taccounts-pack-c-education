import { TrialBalance } from "@/components/trial-balance";

export const metadata = { title: "🧮 帳目核對 — 教育中心會計系統" };

export default function LedgerPage() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">🧮 帳目核對</h1>
      <TrialBalance />
    </div>
  );
}
