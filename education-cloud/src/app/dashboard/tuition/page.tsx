import { TuitionManager } from "@/components/education/tuition-manager";

export const metadata = { title: "💰 學費單 — 教育中心會計系統" };

export default function Page() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">💰 學費單</h1>
      <TuitionManager />
    </div>
  );
}
