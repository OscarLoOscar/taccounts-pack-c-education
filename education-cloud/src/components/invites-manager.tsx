"use client";

/**
 * Admin/OWNER 邀請管理（鐵律：無公開註冊，僅 ADMIN 或 OWNER 可發邀請）
 *  - 指定電郵邀請：對方必須用該電郵接受
 *  - ⚡ 自動 Token：唔使填電郵，對方開連結時自己填電郵開帳號
 * 邀請連結只顯示一次：token 在 DB 只存 SHA-256 hash，無法事後重建。
 */
import { useState } from "react";
import { trpc } from "@/lib/trpc/client";
import { Icon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { formatDate, formatDateTime, friendlyError, roleLabel } from "@/lib/display";

const ROLES = [
  { value: "ACCOUNTANT", label: "會計（可以記帳）" },
  { value: "ADMIN", label: "管理員（可以管理同事同邀請）" },
  { value: "VIEWER", label: "只可睇（唔可以改帳）" },
];

type CreatedInvite = { link: string; token: string; mode: "email" | "open"; fullLink: string };

export function InvitesManager() {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("ACCOUNTANT");
  const [created, setCreated] = useState<CreatedInvite | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => Date.now());
  const listQ = trpc.invite.list.useQuery();
  const createM = trpc.invite.create.useMutation();

  async function createWithEmail(useEmail: boolean) {
    setError(null);
    setCopied(false);
    try {
      const trimmed = email.trim();
      const r = useEmail && trimmed ? await createM.mutateAsync({ email: trimmed, role: role as never }) : await createM.mutateAsync({ role: role as never });
      setCreated({
        link: r.link,
        token: r.token,
        mode: r.mode,
        fullLink: `${window.location.origin}${r.link}`,
      });
      if (useEmail) setEmail("");
      listQ.refetch();
    } catch (err) {
      setError(friendlyError(err));
    }
  }

  async function copyLink() {
    if (!created) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(created.fullLink);
      } else {
        const ta = document.createElement("textarea");
        ta.value = created.fullLink;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("複製失敗，請自行揀選連結複製");
    }
  }

  return (
    <div className="space-y-6">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          createWithEmail(true);
        }}
        className="bg-white rounded-xl border border-slate-200 p-6 space-y-4"
      >
        <h2 className="font-semibold">✉️ 建立同事邀請</h2>
        <p className="text-xs text-slate-500">
          ⚡ 自動 Token：唔使填對方電郵，對方開連結時自己填電郵＋姓名＋密碼就開到帳號。
        </p>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label className="block text-sm font-medium text-slate-700 mb-1">電郵（可留空）</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              placeholder="new-user@company.com（留空 = 自動 Token，對方自己填電郵）"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">對方角色（可以用乜）</label>
            <select
              value={role}
              onChange={(e) => setRole(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              {ROLES.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="primary"
            loading={createM.isPending}
            onClick={() => createWithEmail(false)}
            icon={<Icon name="mail" size={16} />}
          >
            ⚡ 自動產生 Token（唔使填電郵，對方自己開帳號）
          </Button>
          <Button
            type="submit"
            variant="secondary"
            loading={createM.isPending}
            icon={<Icon name="mail" size={16} />}
          >
            📨 建立邀請連結（7 日內有效）
          </Button>
        </div>
        {created && (
          <div className="rounded-lg bg-amber-50 border border-amber-200 p-4 space-y-3" role="status">
            <p className="text-sm font-medium text-amber-800">
              ✅ 已建立邀請連結。⚠️ 呢條連結只會顯示一次，請即刻複製俾對方：
            </p>
            {created.mode === "open" && (
              <p className="text-xs text-amber-800">
                🔓 開放式自動 Token：對方開連結後自己填電郵、姓名同密碼，就會自動開帳號並加入公司。
              </p>
            )}
            <div className="space-y-1">
              <p className="text-xs font-medium text-amber-800">邀請連結</p>
              <p className="font-mono text-xs break-all bg-white rounded p-2 border border-amber-200 select-all">
                {created.fullLink}
              </p>
            </div>
            <div className="space-y-1">
              <p className="text-xs font-medium text-amber-800">Token（如對方要手動貼上）</p>
              <code className="block font-mono text-xs break-all bg-white rounded p-2 border border-amber-200 select-all">
                {created.token}
              </code>
            </div>
            <Button type="button" variant="secondary" onClick={copyLink}>
              {copied ? "✅ 已複製" : "📋 複製連結"}
            </Button>
          </div>
        )}
      </form>

      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <h2 className="font-semibold px-6 pt-5">📨 已發出嘅邀請</h2>
        <table className="w-full text-sm mt-3">
          <thead>
            <tr className="text-left text-slate-500 bg-slate-50 border-b border-slate-200">
              <th className="py-2 px-6">電郵</th>
              <th className="py-2 px-4">角色</th>
              <th className="py-2 px-4">邀請人</th>
              <th className="py-2 px-4">建立時間</th>
              <th className="py-2 px-4">有效至</th>
              <th className="py-2 px-4">狀態</th>
            </tr>
          </thead>
          <tbody>
            {(listQ.data ?? []).length === 0 ? (
              <tr>
                <td colSpan={6} className="py-6 px-6 text-center text-slate-500">
                  仲未發出過邀請。
                </td>
              </tr>
            ) : (
              (listQ.data ?? []).map((inv) => (
                <tr key={inv.id} className="border-b border-slate-100">
                  <td className="py-2 px-6">
                    {inv.email === null ? "🔓 自動 Token（對方自填電郵）" : inv.email}
                  </td>
                  <td className="py-2 px-4">{roleLabel(inv.role)}</td>
                  <td className="py-2 px-4 text-slate-500">{inv.inviter.name ?? inv.inviter.email}</td>
                  <td className="py-2 px-4 text-slate-500">{formatDateTime(inv.createdAt)}</td>
                  <td className="py-2 px-4 text-slate-500">{formatDate(inv.expiresAt)}</td>
                  <td className="py-2 px-4">
                    {inv.acceptedAt ? (
                      <span className="text-green-600">已接受邀請</span>
                    ) : inv.expiresAt.getTime() < now ? (
                      <span className="text-red-500">已過期</span>
                    ) : (
                      <span className="text-amber-600">等對方接受</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
