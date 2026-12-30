"use client";

import { useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { formatMoney } from "@/lib/display";
import {
  ATTENDANCE_LABEL,
  INVOICE_STATUS_CLASS,
  INVOICE_STATUS_LABEL,
  MAKEUP_STATUS_LABEL,
  PLAN_LABEL,
  RECEIPT_STATUS_CLASS,
  RECEIPT_STATUS_LABEL,
  StatusBadge,
} from "@/components/education/shared";
import type {
  EnrollmentBalance,
  ParentPortalData,
  ParentReceiptView,
  ProjectedOccurrence,
} from "@/server/services/education";

type TabKey = "overview" | "timetable" | "attendance" | "invoices" | "receipts" | "makeups";

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: "overview", label: "🏠 概覽" },
  { key: "timetable", label: "📅 時間表" },
  { key: "attendance", label: "✅ 出席" },
  { key: "invoices", label: "💰 學費單" },
  { key: "receipts", label: "🧾 收據" },
  { key: "makeups", label: "🔁 補堂" },
];

const ATTENDANCE_TONE: Record<string, string> = {
  PRESENT: "border-green-200 bg-green-50 text-green-700",
  ABSENT: "border-red-200 bg-red-50 text-red-700",
  LATE: "border-amber-200 bg-amber-50 text-amber-700",
  LEAVE: "border-slate-200 bg-slate-100 text-slate-600",
  MAKEUP: "border-indigo-200 bg-indigo-50 text-indigo-700",
};

function weekdayLabel(weekday: number): string {
  return ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"][weekday] ?? "";
}

function dateLabel(key: string): string {
  const [, m, d] = key.split("-").map(Number);
  const date = new Date(`${key}T00:00:00.000Z`);
  return `${m} 月 ${d} 日（${weekdayLabel(date.getUTCDay())}）`;
}

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function BalanceChips({ balance }: { balance: EnrollmentBalance | null }) {
  if (!balance) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px]">
      <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-indigo-700">
        📚 堂數：額度 {balance.quota ?? "—"} · 已用 {balance.consumed} · 剩餘{" "}
        {balance.remaining ?? "—"}
      </span>
      <span
        className={`rounded-full border px-2 py-0.5 ${
          balance.leaveOverQuota
            ? "border-red-200 bg-red-50 text-red-700"
            : "border-emerald-200 bg-emerald-50 text-emerald-700"
        }`}
      >
        📝 請假：{balance.leavesUsed} / {balance.maxLeavePerTerm ?? "不限"}
        {balance.leaveOverQuota ? "（已超額）" : ""}
      </span>
    </div>
  );
}

function OccurrenceCard({ occ }: { occ: ProjectedOccurrence }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-sm font-semibold text-slate-900">
          {occ.startTime}–{occ.endTime}
        </span>
        <span className="font-medium text-slate-900">{occ.courseName}</span>
        {occ.kind === "exception" && (
          <StatusBadge
            label="🔁 調堂"
            className="border-amber-200 bg-amber-50 text-amber-700"
          />
        )}
        {occ.kind === "extra" && (
          <StatusBadge
            label="➕ 加堂"
            className="border-indigo-200 bg-indigo-50 text-indigo-700"
          />
        )}
      </div>
      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-slate-600">
        <span>🏫 {occ.className}</span>
        {occ.tutorName && <span>🧑‍🏫 {occ.tutorName}</span>}
        {occ.room && <span>🚪 {occ.room}</span>}
      </div>
      {occ.note && <div className="mt-1 text-xs text-slate-500">📝 {occ.note}</div>}
    </div>
  );
}

export function ParentPortal({
  token,
  data,
  initialTab,
}: {
  token: string;
  data: ParentPortalData;
  initialTab?: string;
}) {
  const [tab, setTab] = useState<TabKey>(() =>
    TABS.some((t) => t.key === initialTab) ? (initialTab as TabKey) : "overview",
  );

  // ---- 收據 tab：日期範圍 ----
  const [rFrom, setRFrom] = useState(data.receipts.from);
  const [rTo, setRTo] = useState(data.receipts.to);
  const [rRange, setRRange] = useState({ from: data.receipts.from, to: data.receipts.to });
  const [receipts, setReceipts] = useState<ParentReceiptView[]>(data.receipts.receipts);
  const [rLoading, setRLoading] = useState(false);
  const [rError, setRError] = useState<string | null>(null);

  const timetableByDate = useMemo(() => {
    const map = new Map<string, ProjectedOccurrence[]>();
    for (const occ of data.timetable) {
      const list = map.get(occ.date);
      if (list) list.push(occ);
      else map.set(occ.date, [occ]);
    }
    return [...map.entries()];
  }, [data.timetable]);

  async function loadReceipts(e: FormEvent) {
    e.preventDefault();
    setRError(null);
    if (!rFrom || !rTo) {
      setRError("請填「由」同「至」日期");
      return;
    }
    if (rFrom > rTo) {
      setRError("開始日期不可遲於結束日期");
      return;
    }
    setRLoading(true);
    try {
      const res = await fetch(
        `/api/parent/${encodeURIComponent(token)}/receipts?from=${encodeURIComponent(rFrom)}&to=${encodeURIComponent(rTo)}`,
        { cache: "no-store" },
      );
      const json = (await res.json()) as {
        from?: string;
        to?: string;
        receipts?: ParentReceiptView[];
        error?: string;
      };
      if (!res.ok) {
        setRError(json.error ?? "無法讀取收據");
        return;
      }
      setReceipts(json.receipts ?? []);
      setRRange({ from: json.from ?? rFrom, to: json.to ?? rTo });
    } catch {
      setRError("網絡錯誤，請再試一次");
    } finally {
      setRLoading(false);
    }
  }

  const prevMonth = shiftMonth(data.month, -1);
  const nextMonth = shiftMonth(data.month, 1);

  return (
    <div className="min-h-screen bg-slate-100 pb-10">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white">
        <div className="mx-auto max-w-2xl px-4 pt-4">
          <h1 className="text-lg font-bold text-slate-900">
            🎓 {data.company.name} · 家長專區
          </h1>
          <p className="mt-0.5 text-xs text-slate-500">👋 {data.guardian.name}</p>
        </div>
        <nav className="mx-auto flex max-w-2xl gap-1 overflow-x-auto px-2 py-2" aria-label="家長專區分頁">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              aria-pressed={tab === t.key}
              className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                tab === t.key
                  ? "bg-blue-600 text-white"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              {t.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-2xl space-y-3 px-4 py-4">
        {tab === "overview" && (
          <>
            {data.students.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
                未連結任何學生，請聯絡教育中心。
              </div>
            ) : (
              data.students.map((s) => (
                <section
                  key={s.id}
                  data-testid="parent-student-card"
                  className="space-y-2 rounded-xl border border-slate-200 bg-white p-4"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-bold text-slate-900">🎓 {s.name}</h2>
                    <span className="font-mono text-xs text-slate-500">{s.studentNo}</span>
                    {s.relationship && (
                      <span className="text-xs text-slate-500">🤝 {s.relationship}</span>
                    )}
                    {s.school && <span className="text-xs text-slate-500">🏫 {s.school}</span>}
                  </div>
                  {s.enrollments.length === 0 ? (
                    <p className="text-xs text-slate-400">暫時未有報讀課程。</p>
                  ) : (
                    <div className="space-y-2">
                      {s.enrollments.map((en) => (
                        <div
                          key={en.id}
                          className="rounded-lg border border-slate-200 bg-slate-50 p-2.5"
                        >
                          <div className="flex flex-wrap items-center gap-2 text-sm">
                            <span className="font-medium text-slate-900">{en.courseName}</span>
                            {en.className && (
                              <span className="text-xs text-slate-600">🏫 {en.className}</span>
                            )}
                            {en.tutorName && (
                              <span className="text-xs text-slate-600">🧑‍🏫 {en.tutorName}</span>
                            )}
                            {en.room && (
                              <span className="text-xs text-slate-600">🚪 {en.room}</span>
                            )}
                          </div>
                          <div className="mt-1 text-[11px] text-slate-500">
                            {PLAN_LABEL[en.planType] ?? en.planType} · {en.enrollmentNo}
                          </div>
                          <BalanceChips balance={en.balance} />
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              ))
            )}
            {data.attendanceSummary.length > 0 && (
              <section className="rounded-xl border border-slate-200 bg-white p-4">
                <h2 className="text-sm font-semibold text-slate-900">✅ 出席率</h2>
                <div className="mt-2 space-y-1.5">
                  {data.attendanceSummary.map((sum) => (
                    <div
                      key={sum.studentId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm"
                    >
                      <span className="font-medium text-slate-900">{sum.studentName}</span>
                      <span className="text-xs text-slate-600">
                        出席 {sum.present} · 遲到 {sum.late} · 補堂 {sum.makeup} · 缺席{" "}
                        {sum.absent} · 請假 {sum.leave}
                      </span>
                      <span className="font-semibold text-slate-900">
                        {sum.attendanceRate === null ? "—" : `${sum.attendanceRate}%`}
                      </span>
                    </div>
                  ))}
                </div>
                <p className="mt-2 text-[11px] text-slate-400">
                  出席率 = (出席 + 遲到 + 補堂) ÷ 總堂數
                </p>
              </section>
            )}
          </>
        )}

        {tab === "timetable" && (
          <>
            <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3">
              <Link
                href={`/parent/${encodeURIComponent(token)}?tab=timetable&month=${prevMonth}`}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
              >
                ◀ 上個月
              </Link>
              <span className="font-semibold text-slate-900">📅 {data.month}</span>
              <Link
                href={`/parent/${encodeURIComponent(token)}?tab=timetable&month=${nextMonth}`}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
              >
                下個月 ▶
              </Link>
            </div>
            {timetableByDate.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
                呢個月未有堂。
              </div>
            ) : (
              timetableByDate.map(([date, list]) => (
                <section key={date} className="space-y-1.5">
                  <h2 className="px-1 text-xs font-semibold text-slate-500">
                    {dateLabel(date)}
                  </h2>
                  {list.map((occ, idx) => (
                    <OccurrenceCard key={`${occ.kind}:${occ.classId}:${occ.startTime}:${idx}`} occ={occ} />
                  ))}
                </section>
              ))
            )}
          </>
        )}

        {tab === "attendance" && (
          <>
            {data.attendanceSummary.length > 0 && (
              <section className="rounded-xl border border-slate-200 bg-white p-4">
                <h2 className="text-sm font-semibold text-slate-900">✅ 出席率</h2>
                <div className="mt-2 space-y-1.5">
                  {data.attendanceSummary.map((sum) => (
                    <div key={sum.studentId} className="rounded-lg bg-slate-50 px-3 py-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium text-slate-900">
                          {sum.studentName}
                        </span>
                        <span className="text-sm font-semibold text-slate-900">
                          {sum.attendanceRate === null ? "—" : `${sum.attendanceRate}%`}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500">
                        出席 {sum.present} · 遲到 {sum.late} · 補堂 {sum.makeup} · 缺席{" "}
                        {sum.absent} · 請假 {sum.leave} · 總堂數 {sum.total}
                      </div>
                    </div>
                  ))}
                </div>
                <p className="mt-2 text-[11px] text-slate-400">
                  出席率 = (出席 + 遲到 + 補堂) ÷ 總堂數
                </p>
              </section>
            )}
            {data.attendance.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
                仲未有出席紀錄。
              </div>
            ) : (
              data.attendance.map((r) => (
                <div key={r.id} className="rounded-xl border border-slate-200 bg-white p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-slate-500">{r.date}</span>
                    <span className="font-medium text-slate-900">{r.studentName}</span>
                    <StatusBadge
                      label={ATTENDANCE_LABEL[r.status] ?? r.status}
                      className={ATTENDANCE_TONE[r.status] ?? "border-slate-200 bg-slate-100 text-slate-600"}
                    />
                  </div>
                  <div className="mt-1 text-xs text-slate-600">
                    {r.courseName}
                    {r.className ? ` · ${r.className}` : ""}
                  </div>
                  {r.remark && <div className="mt-1 text-xs text-slate-500">📝 {r.remark}</div>}
                </div>
              ))
            )}
          </>
        )}

        {tab === "invoices" && (
          <>
            <div className="rounded-xl border border-slate-200 bg-white p-3 text-sm">
              <a
                href={`/api/parent/${encodeURIComponent(token)}/statement?period=${encodeURIComponent(data.month)}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50"
              >
                📊 下載本月對帳單 PDF（{data.month}）
              </a>
            </div>
            {data.invoices.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
                未有學費單。
              </div>
            ) : (
              data.invoices.map((inv) => (
                <div key={inv.id} className="rounded-xl border border-slate-200 bg-white p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-900">💰 {inv.period}</span>
                    <span className="font-mono text-xs text-slate-500">{inv.docNo ?? "—"}</span>
                    <StatusBadge
                      label={INVOICE_STATUS_LABEL[inv.status] ?? inv.status}
                      className={INVOICE_STATUS_CLASS[inv.status] ?? INVOICE_STATUS_CLASS.ISSUED}
                    />
                  </div>
                  <div className="mt-1 text-xs text-slate-600">
                    🎓 {inv.studentName}（{inv.studentNo}）· {inv.courseName}
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs">
                    <span className="text-slate-600">總額 {formatMoney(inv.total)}</span>
                    <span className="text-emerald-700">已付 {formatMoney(inv.paidAmount)}</span>
                    <span className="font-semibold text-slate-900">
                      餘額 {formatMoney(inv.remainingAmount)}
                    </span>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2 text-xs">
                    {inv.issueDate && (
                      <span className="text-slate-500">📅 發出 {inv.issueDate}</span>
                    )}
                    {inv.dueDate && (
                      <span className="text-slate-500">⏰ 到期 {inv.dueDate}</span>
                    )}
                    {inv.hasPdf && (
                      <a
                        href={`/api/parent/${encodeURIComponent(token)}/invoices/${inv.id}/pdf`}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-lg border border-blue-300 px-2.5 py-1 text-blue-700 hover:bg-blue-50"
                      >
                        📄 PDF
                      </a>
                    )}
                  </div>
                </div>
              ))
            )}
          </>
        )}

        {tab === "receipts" && (
          <>
            <form
              onSubmit={loadReceipts}
              className="space-y-2 rounded-xl border border-slate-200 bg-white p-4"
              data-testid="parent-receipts-filter"
            >
              <h2 className="text-sm font-semibold text-slate-900">🧾 收據（按付款日期）</h2>
              <div className="flex flex-wrap items-end gap-2">
                <label className="space-y-1 text-xs font-medium text-slate-600">
                  <span>📅 由</span>
                  <input
                    type="date"
                    className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                    value={rFrom}
                    onChange={(e) => setRFrom(e.target.value)}
                    data-testid="receipts-from"
                  />
                </label>
                <label className="space-y-1 text-xs font-medium text-slate-600">
                  <span>📅 至</span>
                  <input
                    type="date"
                    className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                    value={rTo}
                    onChange={(e) => setRTo(e.target.value)}
                    data-testid="receipts-to"
                  />
                </label>
                <button
                  type="submit"
                  disabled={rLoading}
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:bg-blue-300"
                >
                  {rLoading ? "查詢中…" : "🔍 查詢收據"}
                </button>
              </div>
              {rError && (
                <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  ⚠️ {rError}
                </p>
              )}
              <p className="text-[11px] text-slate-400" data-testid="receipts-range">
                顯示 {rRange.from} 至 {rRange.to} 嘅收據（{receipts.length} 張）
              </p>
            </form>

            {receipts.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
                呢段日期未有收據。
              </div>
            ) : (
              receipts.map((r) => (
                <div
                  key={r.id}
                  data-testid="parent-receipt-row"
                  className="rounded-xl border border-slate-200 bg-white p-3"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-slate-500">{r.paymentDate ?? "—"}</span>
                    <span className="font-medium text-slate-900">{r.studentName ?? "—"}</span>
                    <StatusBadge
                      label={RECEIPT_STATUS_LABEL[r.status] ?? r.status}
                      className={RECEIPT_STATUS_CLASS[r.status] ?? RECEIPT_STATUS_CLASS.CONFIRMED}
                    />
                    <span className="ml-auto font-mono text-sm font-semibold text-slate-900">
                      {formatMoney(r.amount)}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-slate-600">
                    {r.payerName && <span>👤 付款人 {r.payerName}</span>}
                    {r.bankRef && <span>🏦 銀行備註 {r.bankRef}</span>}
                    {r.receiptDocNo && (
                      <span className="font-mono text-slate-500">🧾 {r.receiptDocNo}</span>
                    )}
                  </div>
                  {r.hasPdf && (
                    <div className="mt-2">
                      <a
                        href={`/api/parent/${encodeURIComponent(token)}/receipts/${r.id}/pdf`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex rounded-lg border border-blue-300 px-2.5 py-1 text-xs text-blue-700 hover:bg-blue-50"
                      >
                        📄 收據 PDF
                      </a>
                    </div>
                  )}
                </div>
              ))
            )}
          </>
        )}

        {tab === "makeups" && (
          <>
            {data.makeups.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
                未有補堂安排。
              </div>
            ) : (
              data.makeups.map((m) => (
                <div key={m.id} className="rounded-xl border border-slate-200 bg-white p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-slate-900">🔁 {m.studentName}</span>
                    <span className="text-xs text-slate-600">
                      {m.originalDate ?? "—"} → {m.makeupDate ?? "—"}
                    </span>
                    <StatusBadge
                      label={MAKEUP_STATUS_LABEL[m.status] ?? m.status}
                      className="border-indigo-200 bg-indigo-50 text-indigo-700"
                    />
                  </div>
                  <div className="mt-1 text-xs text-slate-600">{m.courseName}</div>
                  {m.remark && <div className="mt-1 text-xs text-slate-500">📝 {m.remark}</div>}
                </div>
              ))
            )}
          </>
        )}
      </main>
    </div>
  );
}
