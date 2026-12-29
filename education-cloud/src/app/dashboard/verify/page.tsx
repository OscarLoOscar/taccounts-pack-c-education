import { ChainVerify } from "@/components/chain-verify";

export const metadata = { title: "🔐 防篡改檢查 — 教育中心會計系統" };

export default function VerifyPage() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">🔐 防篡改檢查</h1>
      <ChainVerify />
    </div>
  );
}
