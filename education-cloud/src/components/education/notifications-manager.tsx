"use client";

import { useState } from "react";
import { trpc } from "@/lib/trpc/client";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/icons";
import { formatDateTime, friendlyError } from "@/lib/display";
import {
  ErrorNote,
  Field,
  StatusBadge,
  SuccessNote,
  cardClass,
  inputClass,
  thClass,
} from "@/components/education/shared";

type NotificationRow = {
  id: string;
  kind: string;
  recipientType: string;
  recipientName: string | null;
  recipientEmail: string | null;
  recipientPhone: string | null;
  subject: string;
  body: string;
  status: string;
  sentAt: string | null;
  error: string | null;
  meta: Record<string, unknown> | null;
  createdAt: string;
};

const KIND_LABEL: Record<string, string> = {
  TUITION_ISSUED: "🧾 學費單發出",
  TUITION_OVERDUE: "⏰ 逾期催繳",
  RECEIPT_CONFIRMED: "✅ 收據確認",
  CLASS_REMINDER: "🗓️ 課堂提示",
  GENERAL: "📢 一般通知",
};

const KIND_CLASS: Record<string, string> = {
  TUITION_ISSUED: "border-blue-200 bg-blue-50 text-blue-700",
  TUITION_OVERDUE: "border-amber-200 bg-amber-50 text-amber-700",
  RECEIPT_CONFIRMED: "border-green-200 bg-green-50 text-green-700",
  CLASS_REMINDER: "border-indigo-200 bg-indigo-50 text-indigo-700",
  GENERAL: "border-slate-200 bg-slate-100 text-slate-600",
};

const RECIPIENT_LABEL: Record<string, string> = {
  STUDENT: "🎓 學生",
  GUARDIAN: "👨‍👩‍👧 家長",
  STAFF: "🧑‍🏫 職員",
};

const STATUS_LABEL: Record<string, string> = {
  QUEUED: "🕒 待發送",
  SENT: "✅ 已發送",
  FAILED: "❌ 失敗",
  SKIPPED: "⏭️ 已略過",
};

const STATUS_CLASS: Record<string, string> = {
  QUEUED: "border-slate-200 bg-slate-100 text-slate-600",
  SENT: "border-green-200 bg-green-50 text-green-700",
  FAILED: "border-red-200 bg-red-50 text-red-600",
  SKIPPED: "border-amber-200 bg-amber-50 text-amber-700",
};

export function NotificationsManager() {
  const utils = trpc.useUtils();
  const [kindFilter, setKindFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const listQ = trpc.education.notifications.list.useQuery({
    kind: kindFilter || undefined,
    status: statusFilter || undefined,
  });
  const sendM = trpc.education.notifications.send.useMutation();
  const retryM = trpc.education.notifications.retry.useMutation();
  const overdueM = trpc.education.tuition.remindOverdue.useMutation();

  const [busyId, setBusyId] = useState<string | null>(null);
  const [overdueBusy, setOverdueBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);

  const rows = (listQ.data?.notifications ?? []) as NotificationRow[];

  async function refresh() {
    setRefreshing(true);
    try {
      await utils.education.notifications.invalidate();
      await listQ.refetch();
    } finally {
      setRefreshing(false);
    }
  }

  async function onSend(row: NotificationRow) {
    setRowError(null);
    setSuccess(null);
    setError(null);
    setBusyId(row.id);
    try {
      const res =
        row.status === "QUEUED"
          ? await sendM.mutateAsync({ id: row.id })
          : await retryM.mutateAsync({ id: row.id });
      const n = res.notification;
      setSuccess(
        `📧 已處理通知（${n.recipientEmail ?? "冇電郵"}）：${
          STATUS_LABEL[n.status] ?? n.status
        }${n.error ? ` — ${n.error}` : ""}`,
      );
      await refresh();
    } catch (err) {
      setRowError(friendlyError(err));
    } finally {
      setBusyId(null);
    }
  }

  async function onGenerateOverdue() {
    setOverdueBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await overdueM.mutateAsync({});
      const s = res.summary;
      setSuccess(
        `📧 逾期催繳完成：檢查 ${s.checked} 張學費單、新建立 ${s.queued} 則、已發送 ${s.sent} 則、失敗 ${s.failed} 則、略過 ${s.skipped} 則（7 日內已通知 ${s.deduped} 則／缺電郵 ${s.noEmail} 則）`,
      );
      await refresh();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setOverdueBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className={cardClass}>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="🔎 類型" className="w-48">
            <select
              className={inputClass}
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value)}
              data-testid="notif-filter-kind"
            >
              <option value="">全部類型</option>
              <option value="TUITION_ISSUED">🧾 學費單發出</option>
              <option value="TUITION_OVERDUE">⏰ 逾期催繳</option>
              <option value="RECEIPT_CONFIRMED">✅ 收據確認</option>
              <option value="CLASS_REMINDER">🗓️ 課堂提示</option>
              <option value="GENERAL">📢 一般通知</option>
            </select>
          </Field>
          <Field label="🏷️ 狀態" className="w-44">
            <select
              className={inputClass}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              data-testid="notif-filter-status"
            >
              <option value="">全部狀態</option>
              <option value="QUEUED">🕒 待發送</option>
              <option value="SENT">✅ 已發送</option>
              <option value="FAILED">❌ 失敗</option>
              <option value="SKIPPED">⏭️ 已略過</option>
            </select>
          </Field>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              loading={refreshing}
              onClick={refresh}
              icon={<Icon name="list" size={14} />}
              data-testid="notif-refresh-btn"
            >
              🔄 重新載入
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={overdueBusy}
              onClick={onGenerateOverdue}
              icon={<Icon name="send" size={14} />}
              data-testid="notif-generate-overdue-btn"
            >
              📧 產生逾期催繳通知
            </Button>
          </div>
        </div>
        <ErrorNote message={error} />
        <SuccessNote message={success} />
        <ErrorNote message={rowError} />
      </div>

      <div className={`${cardClass} overflow-hidden p-0`}>
        <div className="flex items-center justify-between gap-2 px-4 pt-4">
          <h2 className="font-semibold text-slate-900">🔔 通知紀錄（{rows.length}）</h2>
        </div>
        {listQ.isLoading ? (
          <p className="px-4 py-6 text-sm text-slate-500">載入中…</p>
        ) : listQ.error ? (
          <p className="px-4 py-6 text-sm text-red-600">{friendlyError(listQ.error)}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50">
                  <th className={thClass}>時間</th>
                  <th className={thClass}>類型</th>
                  <th className={thClass}>收件人</th>
                  <th className={thClass}>電郵</th>
                  <th className={thClass}>主旨</th>
                  <th className={thClass}>狀態</th>
                  <th className={thClass}>錯誤／備註</th>
                  <th className={thClass}>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                      未有通知紀錄。
                    </td>
                  </tr>
                ) : (
                  rows.map((n) => {
                    const isDev =
                      n.status === "SENT" &&
                      n.meta != null &&
                      (n.meta as { dev?: unknown }).dev === true;
                    const canAct =
                      n.status === "QUEUED" || n.status === "FAILED" || n.status === "SKIPPED";
                    return (
                      <tr key={n.id} className="border-b border-slate-100" data-testid={`notif-row-${n.id}`}>
                        <td className="whitespace-nowrap px-4 py-2 text-xs text-slate-500">
                          {formatDateTime(n.createdAt)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2">
                          <StatusBadge
                            label={KIND_LABEL[n.kind] ?? n.kind}
                            className={KIND_CLASS[n.kind] ?? KIND_CLASS.GENERAL}
                          />
                        </td>
                        <td className="px-4 py-2 text-xs">
                          <div className="whitespace-nowrap font-medium text-slate-900">
                            {RECIPIENT_LABEL[n.recipientType] ?? n.recipientType} · {n.recipientName ?? "—"}
                          </div>
                        </td>
                        <td className="px-4 py-2 font-mono text-[11px] text-slate-600">
                          {n.recipientEmail ?? "—"}
                        </td>
                        <td className="max-w-[260px] px-4 py-2 text-xs text-slate-700" title={n.body}>
                          <div className="truncate font-medium">{n.subject}</div>
                          <div className="truncate text-[11px] text-slate-400">{n.body.split("\n")[0]}</div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-2">
                          <StatusBadge
                            label={STATUS_LABEL[n.status] ?? n.status}
                            className={STATUS_CLASS[n.status] ?? STATUS_CLASS.QUEUED}
                          />
                        </td>
                        <td className="max-w-[220px] px-4 py-2 text-xs text-slate-500">
                          {n.error ? (
                            <span className="text-red-600">⚠️ {n.error}</span>
                          ) : isDev ? (
                            <span>🧪 開發模式（未設 SMTP，模擬寄出）</span>
                          ) : n.sentAt ? (
                            <span>
                              寄出：{formatDateTime(n.sentAt)}
                              {typeof n.meta?.docNo === "string" ? ` · ${n.meta.docNo}` : ""}
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="px-4 py-2">
                          {canAct ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              loading={busyId === n.id}
                              disabled={busyId !== null}
                              onClick={() => onSend(n)}
                              icon={<Icon name="send" size={14} />}
                              data-testid={`notif-send-btn-${n.id}`}
                            >
                              {n.status === "QUEUED" ? "📧 立即發送" : "🔄 重試"}
                            </Button>
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
