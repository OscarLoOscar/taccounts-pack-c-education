import { DocumentsBrowser } from "@/components/documents-browser";

export const metadata = { title: "📁 單據夾 — 教育中心會計系統" };

export default function DocumentsPage() {
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-slate-900">📁 單據夾</h1>
      <DocumentsBrowser />
    </div>
  );
}
