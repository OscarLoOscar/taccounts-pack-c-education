import { EntryForm } from "@/components/entry-form";

export const metadata = { title: "✏️ 記一筆收支 — 教育中心會計系統" };
export const instant = false; // searchParams 讀取 draft id，需動態渲染

export default async function NewEntryPage({
  searchParams,
}: {
  searchParams: Promise<{ draft?: string }>;
}) {
  const { draft } = await searchParams;
  return (
    <div className="max-w-4xl mx-auto space-y-4">
      <h1 className="text-xl font-bold text-slate-900">
        {draft ? "✏️ 編輯未入帳草稿" : "✏️ 記一筆收支"}
      </h1>
      <EntryForm draftId={draft} />
    </div>
  );
}
