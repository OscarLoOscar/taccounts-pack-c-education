import { connection } from "next/server";
import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { ApprovalsManager } from "@/components/approvals-manager";
import { getActiveMembership } from "@/server/authz";

export const metadata = { title: "待批核 — TAccounts" };
export const instant = false;

export default async function ApprovalsPage() {
  await connection();
  const session = await auth();
  const membership = await getActiveMembership(session);
  if (!membership || (membership.role !== "ADMIN" && membership.role !== "OWNER")) {
    redirect("/dashboard");
  }
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">待批核分錄</h1>
      <p className="text-sm text-slate-500">
        claudecode-accounting 或其他整合提交的分錄在此批核後，才會寫入防竄改雜湊鏈。
      </p>
      <ApprovalsManager />
    </div>
  );
}
