import { CompanySelector } from "@/components/company-selector";

export const metadata = { title: "🏫 選擇教育中心 — 教育中心會計系統" };
export const instant = false;

export default function SelectCompanyPage() {
  return (
    <div className="max-w-md mx-auto space-y-4">
      <h1 className="text-xl font-bold text-slate-900">🏫 選擇教育中心</h1>
      <CompanySelector />
    </div>
  );
}
