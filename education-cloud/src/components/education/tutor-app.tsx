"use client";

import { useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { ATTENDANCE_LABEL, StatusBadge } from "@/components/education/shared";
import type { ProjectedOccurrence, TutorPortalData } from "@/server/services/education";

type TabKey = "classes" | "timetable" | "attendance";

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: "classes", label: "🏫 我的班別" },
  { key: "timetable", label: "📅 時間表" },
  { key: "attendance", label: "✋ 點名" },
];

type AttendanceStatus = "PRESENT" | "ABSENT" | "LATE" | "LEAVE" | "MAKEUP";

function todayString(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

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

function OccurrenceCard({ occ }: { occ: ProjectedOccurrence }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-sm font-semibold text-slate-900">
          {occ.startTime}–{occ.endTime}
        </span>
        <span className="font-medium text-slate-900">{occ.courseName}</span>
        {occ.kind === "exception" && (
          <StatusBadge label="🔁 調堂" className="border-amber-200 bg-amber-50 text-amber-700" />
        )}
        {occ.kind === "extra" && (
          <StatusBadge label="➕ 加堂" className="border-indigo-200 bg-indigo-50 text-indigo-700" />
        )}
      </div>
      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-slate-600">
        <span>🏫 {occ.className}</span>
        {occ.room && <span>🚪 {occ.room}</span>}
      </div>
      {occ.note && <div className="mt-1 text-xs text-slate-500">📝 {occ.note}</div>}
    </div>
  );
}

export function TutorApp({
  token,
  data,
  initialTab,
}: {
  token: string;
  data: TutorPortalData;
  initialTab?: string;
}) {
  const [tab, setTab] = useState<TabKey>(() =>
    TABS.some((t) => t.key === initialTab) ? (initialTab as TabKey) : "classes",
  );

  const options = useMemo(
    () =>
      data.classes.flatMap((cls) =>
        cls.students.map((s) => ({
          enrollmentId: s.enrollmentId,
          studentNo: s.studentNo,
          studentName: s.studentName,
          classId: cls.id,
          className: cls.name,
          courseName: cls.courseName,
        })),
      ),
    [data.classes],
  );

  const timetableByDate = useMemo(() => {
    const map = new Map<string, ProjectedOccurrence[]>();
    for (const occ of data.timetable) {
      const list = map.get(occ.date);
      if (list) list.push(occ);
      else map.set(occ.date, [occ]);
    }
    return [...map.entries()];
  }, [data.timetable]);

  // ---- 快速點名 ----
  const [enrollmentId, setEnrollmentId] = useState(options[0]?.enrollmentId ?? "");
  const [sessionDate, setSessionDate] = useState(() => todayString());
  const [status, setStatus] = useState<AttendanceStatus>("PRESENT");
  const [remark, setRemark] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function onSubmitAttendance(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (!enrollmentId) {
      setError("請揀學生");
      return;
    }
    if (!sessionDate) {
      setError("請填上堂日期");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/tutor/${encodeURIComponent(token)}/attendance`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          enrollmentId,
          sessionDate,
          status,
          remark: remark.trim() ? remark.trim() : null,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        record?: { studentName: string; sessionDate: string; status: string };
      };
      if (!res.ok || !json.ok) {
        setError(json.error ?? "點名失敗，請再試一次");
        return;
      }
      setSuccess(
        `✅ 已為 ${json.record?.studentName ?? ""} 記錄 ${json.record?.sessionDate ?? sessionDate}：${
          ATTENDANCE_LABEL[json.record?.status ?? status] ?? status
        }`,
      );
      setRemark("");
    } catch {
      setError("網絡錯誤，請再試一次");
    } finally {
      setBusy(false);
    }
  }

  const prevMonth = shiftMonth(data.month, -1);
  const nextMonth = shiftMonth(data.month, 1);

  return (
    <div className="min-h-screen bg-slate-100 pb-10">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white">
        <div className="mx-auto max-w-2xl px-4 pt-4">
          <h1 className="text-lg font-bold text-slate-900">
            🧑‍🏫 {data.tutor.name} · 導師 App
          </h1>
          <p className="mt-0.5 text-xs text-slate-500">
            🏫 {data.company.name} · {data.tutor.tutorNo}
          </p>
        </div>
        <nav className="mx-auto flex max-w-2xl gap-1 overflow-x-auto px-2 py-2" aria-label="導師 App 分頁">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              aria-pressed={tab === t.key}
              className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                tab === t.key ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              {t.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-2xl space-y-3 px-4 py-4">
        {tab === "classes" && (
          <>
            <section className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold text-slate-900">🧑‍🏫 {data.tutor.name}</h2>
                <span className="font-mono text-xs text-slate-500">{data.tutor.tutorNo}</span>
              </div>
              <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600">
                {data.tutor.speciality && <span>🎯 {data.tutor.speciality}</span>}
                {data.tutor.phone && <span>📞 {data.tutor.phone}</span>}
                {data.tutor.email && <span>✉️ {data.tutor.email}</span>}
              </div>
            </section>

            {data.classes.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
                暫時未任教任何班別。
              </div>
            ) : (
              data.classes.map((cls) => (
                <section
                  key={cls.id}
                  data-testid="tutor-class-card"
                  className="space-y-2 rounded-xl border border-slate-200 bg-white p-4"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-slate-500">{cls.code}</span>
                    <h2 className="text-base font-bold text-slate-900">📚 {cls.name}</h2>
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-600">
                      👥 {cls.students.length} 位學生
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600">
                    <span>📖 {cls.courseName}</span>
                    {cls.room && <span>🚪 {cls.room}</span>}
                    <span>🗓️ {cls.schedulesText}</span>
                  </div>
                  {cls.students.length === 0 ? (
                    <p className="text-xs text-slate-400">未有學生報讀。</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {cls.students.map((s) => (
                        <li
                          key={s.enrollmentId}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
                        >
                          <span className="text-sm">
                            <span className="font-medium text-slate-900">🎓 {s.studentName}</span>
                            <span className="ml-1.5 font-mono text-[11px] text-slate-500">
                              {s.studentNo}
                            </span>
                          </span>
                          <span className="text-xs text-slate-600">
                            {s.guardianName ? `👨‍👩‍👧 ${s.guardianName}` : "未有家長資料"}
                            {s.guardianContact ? ` · 📞 ${s.guardianContact}` : ""}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              ))
            )}
          </>
        )}

        {tab === "timetable" && (
          <>
            <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3">
              <Link
                href={`/tutor/${encodeURIComponent(token)}?tab=timetable&month=${prevMonth}`}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
              >
                ◀ 上個月
              </Link>
              <span className="font-semibold text-slate-900">📅 {data.month}</span>
              <Link
                href={`/tutor/${encodeURIComponent(token)}?tab=timetable&month=${nextMonth}`}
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
          <form
            onSubmit={onSubmitAttendance}
            className="space-y-3 rounded-xl border border-slate-200 bg-white p-4"
          >
            <h2 className="font-semibold text-slate-900">✋ 課堂點名</h2>
            {options.length === 0 ? (
              <p className="text-sm text-slate-500">暫時未有可點名嘅學生。</p>
            ) : (
              <>
                <label className="block space-y-1 text-xs font-medium text-slate-600">
                  <span>📝 班別／學生 *</span>
                  <select
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                    value={enrollmentId}
                    onChange={(e) => setEnrollmentId(e.target.value)}
                    required
                  >
                    {data.classes.map((cls) => (
                      <optgroup key={cls.id} label={`${cls.code} · ${cls.name}`}>
                        {cls.students.map((s) => (
                          <option key={s.enrollmentId} value={s.enrollmentId}>
                            {s.studentName}（{s.studentNo}）
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </label>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block space-y-1 text-xs font-medium text-slate-600">
                    <span>📅 上堂日期 *</span>
                    <input
                      type="date"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                      value={sessionDate}
                      onChange={(e) => setSessionDate(e.target.value)}
                      required
                    />
                  </label>
                  <label className="block space-y-1 text-xs font-medium text-slate-600">
                    <span>✅ 出席狀態</span>
                    <select
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                      value={status}
                      onChange={(e) => setStatus(e.target.value as AttendanceStatus)}
                    >
                      <option value="PRESENT">✅ 出席</option>
                      <option value="ABSENT">❌ 缺席</option>
                      <option value="LATE">⏰ 遲到</option>
                      <option value="LEAVE">📝 請假</option>
                      <option value="MAKEUP">🔁 補堂</option>
                    </select>
                  </label>
                </div>
                <label className="block space-y-1 text-xs font-medium text-slate-600">
                  <span>📝 備註</span>
                  <input
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                    value={remark}
                    onChange={(e) => setRemark(e.target.value)}
                    placeholder="例如：病假，有醫生紙"
                  />
                </label>
                {error && (
                  <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                    ⚠️ {error}
                  </p>
                )}
                {success && (
                  <p role="status" className="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-700">
                    {success}
                  </p>
                )}
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:bg-blue-300"
                >
                  {busy ? "儲存中…" : "💾 儲存點名紀錄"}
                </button>
              </>
            )}
          </form>
        )}
      </main>
    </div>
  );
}
