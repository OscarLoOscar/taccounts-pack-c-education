"use client";

import { useState, type FormEvent } from "react";
import { Button, buttonClasses } from "@/components/ui/button";
import { Icon } from "@/components/icons";
import { formatDate, formatDateTime, friendlyError } from "@/lib/display";
import { ErrorNote, Field, SuccessNote, inputClass, toNullable } from "@/components/education/shared";

export type AccessTokenRow = {
  id: string;
  label: string | null;
  expiresAt: Date | string | null;
  revokedAt: Date | string | null;
  lastUsedAt: Date | string | null;
  createdAt: Date | string;
};

function tokenStatus(token: AccessTokenRow): { label: string; className: string; active: boolean } {
  if (token.revokedAt) {
    return { label: "🚫 已撤銷", className: "border-slate-200 bg-slate-100 text-slate-500", active: false };
  }
  if (token.expiresAt && new Date(token.expiresAt).getTime() <= Date.now()) {
    return { label: "⌛ 已過期", className: "border-amber-200 bg-amber-50 text-amber-700", active: false };
  }
  return { label: "🟢 有效", className: "border-green-200 bg-green-50 text-green-700", active: true };
}

/**
 * 共用 token 連結面板（家長 Portal 連結／導師 App 連結）：
 *  - 建立後明文連結只顯示一次（DB 只存 SHA-256）
 *  - 可複製、開啟、撤銷；列出有效期／最後使用時間
 */
export function AccessTokenPanel({
  entityName,
  tokens,
  loading,
  loadError,
  onRefresh,
  onCreate,
  onRevoke,
}: {
  entityName: string;
  tokens: AccessTokenRow[];
  loading: boolean;
  loadError?: string | null;
  onRefresh: () => Promise<void>;
  onCreate: (input: { label: string | null; expiresInDays: number | null }) => Promise<{ path: string }>;
  onRevoke: (tokenId: string) => Promise<void>;
}) {
  const [label, setLabel] = useState("");
  const [days, setDays] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [createdPath, setCreatedPath] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // createdPath 只會喺用戶互動後（client 端）先有值，所以唔會有 SSR hydration 差異
  const fullUrl = createdPath
    ? `${typeof window !== "undefined" ? window.location.origin : ""}${createdPath}`
    : "";

  async function onCreateSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setCopied(false);
    let expiresInDays: number | null = null;
    if (days.trim()) {
      const n = Number(days);
      if (!Number.isInteger(n) || n < 1 || n > 3650) {
        setError("有效日數必須為 1 至 3650 日（留空＝長期有效）");
        return;
      }
      expiresInDays = n;
    }
    setBusy("create");
    try {
      const res = await onCreate({ label: toNullable(label), expiresInDays });
      setCreatedPath(res.path);
      setSuccess(`✅ 已產生${entityName}連結（只會顯示一次，請立即複製）`);
      setLabel("");
      setDays("");
      await onRefresh();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  async function onCopy() {
    if (!fullUrl) return;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopied(true);
    } catch {
      setError("複製失敗，請手動複製連結");
    }
  }

  async function onRevokeClick(token: AccessTokenRow) {
    if (!window.confirm(`🚫 確定撤銷呢條${entityName}連結？撤銷後對方即刻無法使用。`)) return;
    setError(null);
    setSuccess(null);
    setBusy(`revoke:${token.id}`);
    try {
      await onRevoke(token.id);
      setSuccess(`🚫 已撤銷${entityName}連結`);
      await onRefresh();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mt-2 space-y-3 rounded-lg border border-blue-200 bg-blue-50/50 p-3 text-xs">
      <form onSubmit={onCreateSubmit} className="space-y-2 rounded-lg border border-slate-200 bg-white p-2.5">
        <h5 className="text-xs font-semibold text-slate-800">🔗 {entityName}連結</h5>
        <div className="grid gap-2 sm:grid-cols-3">
          <Field label="🏷️ 標籤（選填）">
            <input
              className={inputClass}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={entityName === "家長" ? "例如：媽媽手機" : "例如：導師手機"}
            />
          </Field>
          <Field label="⏳ 有效日數（留空＝長期有效）">
            <input
              className={inputClass}
              type="number"
              min={1}
              max={3650}
              value={days}
              onChange={(e) => setDays(e.target.value)}
              placeholder="例如：30"
            />
          </Field>
          <div className="flex items-end">
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={busy === "create"}
              disabled={busy !== null}
              icon={<Icon name="link" size={14} />}
              data-testid="access-token-create"
            >
              ➕ 產生{entityName}連結
            </Button>
          </div>
        </div>
      </form>

      {error && <ErrorNote message={error} />}
      {success && <SuccessNote message={success} />}

      {createdPath && (
        <div className="space-y-1.5 rounded-lg border border-green-300 bg-green-50 p-2.5">
          <div className="font-medium text-green-800">🔑 新連結（只顯示一次）</div>
          <div className="flex flex-wrap gap-1.5">
            <input
              readOnly
              value={fullUrl}
              onFocus={(e) => e.currentTarget.select()}
              className={`${inputClass} min-w-[220px] flex-1 font-mono text-[11px]`}
              data-testid="access-token-url"
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={onCopy}
              icon={<Icon name="clipboard" size={14} />}
              data-testid="access-token-copy"
            >
              {copied ? "✅ 已複製" : "📋 複製連結"}
            </Button>
            <a
              href={createdPath}
              target="_blank"
              rel="noreferrer"
              className={buttonClasses("secondary", "sm")}
            >
              ↗️ 開啟
            </a>
          </div>
        </div>
      )}

      <div className="space-y-1.5">
        <div className="font-medium text-slate-700">🗂️ 已有連結（{tokens.length}）</div>
        {loadError && <ErrorNote message={loadError} />}
        {loading ? (
          <p className="text-slate-500">載入中…</p>
        ) : tokens.length === 0 ? (
          <p className="text-slate-400">仲未有任何連結。</p>
        ) : (
          tokens.map((t) => {
            const st = tokenStatus(t);
            return (
              <div
                key={t.id}
                data-testid="access-token-row"
                className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
              >
                <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${st.className}`}>
                  {st.label}
                </span>
                {t.label && <span className="font-medium text-slate-800">🏷️ {t.label}</span>}
                <span className="text-slate-500">📅 建立 {formatDate(t.createdAt)}</span>
                {t.expiresAt && <span className="text-slate-500">⏳ 到期 {formatDate(t.expiresAt)}</span>}
                {t.lastUsedAt && (
                  <span className="text-slate-500">👀 最後使用 {formatDateTime(t.lastUsedAt)}</span>
                )}
                {st.active && (
                  <Button
                    type="button"
                    variant="danger"
                    size="sm"
                    className="ml-auto"
                    loading={busy === `revoke:${t.id}`}
                    disabled={busy !== null}
                    onClick={() => onRevokeClick(t)}
                    icon={<Icon name="trash" size={14} />}
                  >
                    🚫 撤銷
                  </Button>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
