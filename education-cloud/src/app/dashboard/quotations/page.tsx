import { connection } from "next/server";
import { auth } from "@/auth";
import { TradeDocumentsManager } from "@/components/education/trade-documents-manager";
import { getActiveMembership } from "@/server/authz";

export const metadata = { title: "📄 報價／發票／收據／對帳單 — 教育中心會計系統" };
export const instant = false;

export default async function Page() {
  await connection();
  const session = await auth();
  const membership = await getActiveMembership(session);
  const isAdmin = membership?.role === "ADMIN" || membership?.role === "OWNER";
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">📄 報價／發票／收據／對帳單</h1>
      <TradeDocumentsManager isAdmin={isAdmin} />
    </div>
  );
}
