import { TAccount } from "@/components/taccount";

export const metadata = { title: "📑 T 字帳 — 教育中心會計系統" };

export default function Page() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">📑 T 字帳</h1>
      <TAccount />
    </div>
  );
}
