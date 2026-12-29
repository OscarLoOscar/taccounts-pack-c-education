import { MfaManager } from "@/components/mfa-manager";

export const metadata = { title: "🔑 雙重認證 — 教育中心會計系統" };

export default function MfaSettingsPage() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">🔑 雙重認證</h1>
      <MfaManager />
    </div>
  );
}
