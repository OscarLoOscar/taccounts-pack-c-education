"use client";

import { useState, type FormEvent } from "react";
import { trpc } from "@/lib/trpc/client";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/icons";
import { formatDate, friendlyError } from "@/lib/display";
import {
  ATTENDANCE_LABEL,
  ErrorNote,
  Field,
  MAKEUP_STATUS_LABEL,
  SuccessNote,
  cardClass,
  inputClass,
  thClass,
  toNullable,
} from "@/components/education/shared";

type AttendanceStatus = "PRESENT" | "ABSENT" | "LATE" | "LEAVE" | "MAKEUP";

function todayString(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function MakeupRow({
  makeup,
  onChanged,
}: {
  makeup: {
    id: string;
    originalDate: Date | string | null;
    makeupDate: Date | string;
    status: string;
    remark: string | null;
    student: { name: string; studentNo: string };
    enrollment: { enrollmentNo: string };
  };
  onChanged: () => Promise<void>;
}) {
  const updateM = trpc.education.makeup.update.useMutation();
  const [busy, setBusy] = useState<"completed" | "cancelled" | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);

  async function update(status: "completed" | "cancelled") {
    setRowError(null);
    if (status === "completed") {
      const ok = window.confirm("✅ 確定完成補堂？會同時幫學生點名為「補堂」出席。");
      if (!ok) return;
    } else {
      const ok = window.confirm("❌ 確定取消呢堂補堂？");
      if (!ok) return;
    }
    setBusy(status);
    try {
      await updateM.mutateAsync({ id: makeup.id, status, recordAttendance: status === "completed" });
      await onChanged();
    } catch (err) {
      setRowError(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <tr className="border-b border-slate-100">
      <td className="px-4 py-2">
        <div className="font-medium text-slate-900">{makeup.student.name}</div>
        <div className="font-mono text-[11px] text-slate-500">{makeup.student.studentNo}</div>
      </td>
      <td className="px-4 py-2 font-mono text-xs">{makeup.enrollment.enrollmentNo}</td>
      <td className="px-4 py-2 text-xs text-slate-600">
        {makeup.originalDate ? formatDate(makeup.originalDate) : "—"}
      </td>
      <td className="px-4 py-2 text-xs font-medium">{formatDate(makeup.makeupDate)}</td>
      <td className="px-4 py-2 text-xs">{MAKEUP_STATUS_LABEL[makeup.status] ?? makeup.status}</td>
      <td className="px-4 py-2 text-xs text-slate-600">{makeup.remark ?? "—"}</td>
      <td className="px-4 py-2">
        {makeup.status === "scheduled" ? (
          <div className="flex flex-wrap gap-1.5">
            <Button
              variant="primary"
              size="sm"
              loading={busy === "completed"}
              disabled={busy !== null}
              onClick={() => update("completed")}
              icon={<Icon name="check" size={14} />}
            >
              ✅ 完成
            </Button>
            <Button
              variant="danger"
              size="sm"
              loading={busy === "cancelled"}
              disabled={busy !== null}
              onClick={() => update("cancelled")}
              icon={<Icon name="x" size={14} />}
            >
              ❌ 取消
            </Button>
          </div>
        ) : (
          <span className="text-xs text-slate-400">已處理</span>
        )}
        {rowError && <p className="mt-1 text-xs text-red-600">{rowError}</p>}
      </td>
    </tr>
  );
}

export function AttendanceManager() {
  const enrollmentsQ = trpc.education.enrollment.list.useQuery({ status: "ACTIVE" });
  const attendanceQ = trpc.education.attendance.list.useQuery({});
  const makeupsQ = trpc.education.makeup.list.useQuery({});
  const classesQ = trpc.education.class.list.useQuery({});
  const recordM = trpc.education.attendance.record.useMutation();
  const scheduleM = trpc.education.makeup.schedule.useMutation();

  // ---- attendance summary filter ----
  const [sumFrom, setSumFrom] = useState("");
  const [sumTo, setSumTo] = useState("");
  const [sumClassId, setSumClassId] = useState("");
  const [sumApplied, setSumApplied] = useState<{ from?: string; to?: string; classId?: string }>({});
  const summaryQ = trpc.education.attendance.summary.useQuery(sumApplied);

  function onApplySummary(e: FormEvent) {
    e.preventDefault();
    setSumApplied({
      ...(sumFrom ? { from: sumFrom } : {}),
      ...(sumTo ? { to: sumTo } : {}),
      ...(sumClassId ? { classId: sumClassId } : {}),
    });
  }

  // ---- attendance form ----
  const [aEnrollmentId, setAEnrollmentId] = useState("");
  const [aDate, setADate] = useState(() => todayString());
  const [aStatus, setAStatus] = useState<AttendanceStatus>("PRESENT");
  const [aRemark, setARemark] = useState("");
  const [aError, setAError] = useState<string | null>(null);
  const [aSuccess, setASuccess] = useState<string | null>(null);

  // ---- makeup form ----
  const [mEnrollmentId, setMEnrollmentId] = useState("");
  const [mOriginalDate, setMOriginalDate] = useState("");
  const [mMakeupDate, setMMakeupDate] = useState(() => todayString());
  const [mRemark, setMRemark] = useState("");
  const [mError, setMError] = useState<string | null>(null);
  const [mSuccess, setMSuccess] = useState<string | null>(null);

  const enrollments = enrollmentsQ.data?.enrollments ?? [];
  const records = attendanceQ.data?.records ?? [];
  const makeups = makeupsQ.data?.makeups ?? [];
  const classes = classesQ.data?.classes ?? [];
  const summaryRows = summaryQ.data?.rows ?? [];
  const summaryByClass = summaryQ.data?.byClass ?? [];

  async function onRecord(e: FormEvent) {
    e.preventDefault();
    setAError(null);
    setASuccess(null);
    if (!aEnrollmentId) {
      setAError("請揀報讀紀錄（學生＋課程）");
      return;
    }
    if (!aDate) {
      setAError("請填點名日期");
      return;
    }
    try {
      const res = await recordM.mutateAsync({
        enrollmentId: aEnrollmentId,
        sessionDate: aDate,
        status: aStatus,
        remark: toNullable(aRemark),
      });
      setASuccess(
        `✅ 已為 ${res.record.student.name} 記錄 ${aDate}：${ATTENDANCE_LABEL[aStatus] ?? aStatus}`,
      );
      setARemark("");
      await Promise.all([attendanceQ.refetch(), summaryQ.refetch()]);
    } catch (err) {
      setAError(friendlyError(err));
    }
  }

  async function onScheduleMakeup(e: FormEvent) {
    e.preventDefault();
    setMError(null);
    setMSuccess(null);
    if (!mEnrollmentId) {
      setMError("請揀報讀紀錄（學生＋課程）");
      return;
    }
    if (!mMakeupDate) {
      setMError("請填補堂日期");
      return;
    }
    try {
      const res = await scheduleM.mutateAsync({
        enrollmentId: mEnrollmentId,
        originalDate: toNullable(mOriginalDate),
        makeupDate: mMakeupDate,
        remark: toNullable(mRemark),
      });
      setMSuccess(`✅ 已為 ${res.makeup.student.name} 排期 ${mMakeupDate} 補堂`);
      setMOriginalDate("");
      setMRemark("");
      await makeupsQ.refetch();
    } catch (err) {
      setMError(friendlyError(err));
    }
  }

  return (
    <div className="space-y-4">
      {/* 出席率統計 */}
      <section className={cardClass} data-testid="attendance-summary">
        <h2 className="font-semibold text-slate-900">📊 出席率統計</h2>
        <form onSubmit={onApplySummary} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="📅 由">
            <input
              className={inputClass}
              type="date"
              value={sumFrom}
              onChange={(e) => setSumFrom(e.target.value)}
              data-testid="summary-from"
            />
          </Field>
          <Field label="📅 至">
            <input
              className={inputClass}
              type="date"
              value={sumTo}
              onChange={(e) => setSumTo(e.target.value)}
              data-testid="summary-to"
            />
          </Field>
          <Field label="🏫 班別">
            <select
              className={inputClass}
              value={sumClassId}
              onChange={(e) => setSumClassId(e.target.value)}
              data-testid="summary-class"
            >
              <option value="">— 全部班別 —</option>
              {classes.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.code} · {k.name}
                </option>
              ))}
            </select>
          </Field>
          <div className="flex items-end">
            <Button
              type="submit"
              variant="secondary"
              loading={summaryQ.isFetching}
              icon={<Icon name="chart" size={16} />}
              data-testid="summary-apply"
            >
              🔍 套用篩選
            </Button>
          </div>
        </form>
        <p className="text-xs text-slate-500">
          ℹ️ {summaryQ.data?.formula ?? "出席率 = (出席 + 遲到 + 補堂) ÷ 總堂數"}
        </p>
        {summaryQ.isLoading ? (
          <p className="py-2 text-sm text-slate-500">載入中…</p>
        ) : summaryQ.error ? (
          <p className="py-2 text-sm text-red-600">{friendlyError(summaryQ.error)}</p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50">
                    <th className={thClass}>學生</th>
                    <th className={thClass}>課程／班別</th>
                    <th className={thClass}>✅ 出席</th>
                    <th className={thClass}>❌ 缺席</th>
                    <th className={thClass}>⏰ 遲到</th>
                    <th className={thClass}>📝 請假</th>
                    <th className={thClass}>🔁 補堂</th>
                    <th className={thClass}>總堂數</th>
                    <th className={thClass}>📈 出席率</th>
                  </tr>
                </thead>
                <tbody>
                  {summaryRows.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-6 text-center text-slate-400">
                        呢個篩選範圍未有出席紀錄。
                      </td>
                    </tr>
                  ) : (
                    summaryRows.map((row) => (
                      <tr key={row.enrollmentId} className="border-b border-slate-100" data-testid="summary-row">
                        <td className="px-4 py-2">
                          <span className="font-medium text-slate-900">{row.studentName}</span>
                          <span className="ml-1 font-mono text-[11px] text-slate-500">{row.studentNo}</span>
                        </td>
                        <td className="px-4 py-2 text-xs text-slate-600">
                          {row.courseName}
                          {row.className ? ` · ${row.className}` : ""}
                        </td>
                        <td className="px-4 py-2 text-xs">{row.present}</td>
                        <td className="px-4 py-2 text-xs">{row.absent}</td>
                        <td className="px-4 py-2 text-xs">{row.late}</td>
                        <td className="px-4 py-2 text-xs">{row.leave}</td>
                        <td className="px-4 py-2 text-xs">{row.makeup}</td>
                        <td className="px-4 py-2 text-xs font-medium">{row.total}</td>
                        <td className="px-4 py-2 text-sm font-semibold text-slate-900" data-testid="summary-rate">
                          {row.attendanceRate === null ? "—" : `${row.attendanceRate}%`}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            {summaryByClass.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50">
                      <th className={thClass}>班別統計</th>
                      <th className={thClass}>✅ 出席</th>
                      <th className={thClass}>❌ 缺席</th>
                      <th className={thClass}>⏰ 遲到</th>
                      <th className={thClass}>📝 請假</th>
                      <th className={thClass}>🔁 補堂</th>
                      <th className={thClass}>總堂數</th>
                      <th className={thClass}>📈 出席率</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summaryByClass.map((cls) => (
                      <tr key={cls.classId ?? "__none__"} className="border-b border-slate-100">
                        <td className="px-4 py-2 text-xs font-medium text-slate-900">
                          {cls.classCode ? `${cls.classCode} · ` : ""}
                          {cls.className ?? "未指定班別"}
                        </td>
                        <td className="px-4 py-2 text-xs">{cls.present}</td>
                        <td className="px-4 py-2 text-xs">{cls.absent}</td>
                        <td className="px-4 py-2 text-xs">{cls.late}</td>
                        <td className="px-4 py-2 text-xs">{cls.leave}</td>
                        <td className="px-4 py-2 text-xs">{cls.makeup}</td>
                        <td className="px-4 py-2 text-xs font-medium">{cls.total}</td>
                        <td className="px-4 py-2 text-sm font-semibold text-slate-900">
                          {cls.attendanceRate === null ? "—" : `${cls.attendanceRate}%`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      {/* 點名 */}
      <form onSubmit={onRecord} className={cardClass}>
        <h2 className="font-semibold text-slate-900">✋ 課堂點名</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="📝 學生／報讀紀錄 *" className="lg:col-span-2">
            <select className={inputClass} value={aEnrollmentId} onChange={(e) => setAEnrollmentId(e.target.value)} required>
              <option value="">— 請揀學生 —</option>
              {enrollments.map((en) => (
                <option key={en.id} value={en.id}>
                  {en.student.name}（{en.student.studentNo}）· {en.course.name}
                  {en.courseClass ? ` / ${en.courseClass.name}` : ""}
                </option>
              ))}
            </select>
          </Field>
          <Field label="📅 上堂日期 *">
            <input className={inputClass} type="date" value={aDate} onChange={(e) => setADate(e.target.value)} required />
          </Field>
          <Field label="✅ 出席狀態">
            <select className={inputClass} value={aStatus} onChange={(e) => setAStatus(e.target.value as AttendanceStatus)}>
              <option value="PRESENT">✅ 出席</option>
              <option value="ABSENT">❌ 缺席</option>
              <option value="LATE">⏰ 遲到</option>
              <option value="LEAVE">📝 請假</option>
              <option value="MAKEUP">🔁 補堂</option>
            </select>
          </Field>
          <Field label="📝 備註" className="sm:col-span-2 lg:col-span-4">
            <input className={inputClass} value={aRemark} onChange={(e) => setARemark(e.target.value)} placeholder="例如：病假，有醫生紙" />
          </Field>
        </div>
        <ErrorNote message={aError} />
        <SuccessNote message={aSuccess} />
        <Button type="submit" variant="primary" loading={recordM.isPending} icon={<Icon name="save" size={16} />}>
          💾 儲存點名紀錄
        </Button>
      </form>

      <div className={`${cardClass} overflow-hidden p-0`}>
        <h2 className="px-4 pt-4 font-semibold text-slate-900">🗓️ 點名紀錄（{records.length}）</h2>
        {attendanceQ.isLoading ? (
          <p className="px-4 py-6 text-sm text-slate-500">載入中…</p>
        ) : attendanceQ.error ? (
          <p className="px-4 py-6 text-sm text-red-600">{friendlyError(attendanceQ.error)}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50">
                  <th className={thClass}>日期</th>
                  <th className={thClass}>學生</th>
                  <th className={thClass}>課程／班別</th>
                  <th className={thClass}>狀態</th>
                  <th className={thClass}>備註</th>
                  <th className={thClass}>記錄人</th>
                </tr>
              </thead>
              <tbody>
                {records.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                      仲未有點名紀錄，用上面表格幫學生點名啦。
                    </td>
                  </tr>
                ) : (
                  records.map((r) => (
                    <tr key={r.id} className="border-b border-slate-100">
                      <td className="px-4 py-2 font-mono text-xs">{formatDate(r.sessionDate)}</td>
                      <td className="px-4 py-2">
                        <span className="font-medium text-slate-900">{r.student.name}</span>
                        <span className="ml-1 font-mono text-[11px] text-slate-500">{r.student.studentNo}</span>
                      </td>
                      <td className="px-4 py-2 text-xs text-slate-600">
                        {r.enrollment.course.name}
                        {r.enrollment.courseClass ? ` · ${r.enrollment.courseClass.name}` : ""}
                      </td>
                      <td className="px-4 py-2 text-xs">{ATTENDANCE_LABEL[r.status] ?? r.status}</td>
                      <td className="px-4 py-2 text-xs text-slate-600">{r.remark ?? "—"}</td>
                      <td className="px-4 py-2 text-xs text-slate-500" data-testid="attendance-recorded-by">
                        🧑‍💻 {r.recordedBy ?? "—"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 補堂 */}
      <form onSubmit={onScheduleMakeup} className={cardClass}>
        <h2 className="font-semibold text-slate-900">🔁 安排補堂</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="📝 學生／報讀紀錄 *" className="lg:col-span-2">
            <select className={inputClass} value={mEnrollmentId} onChange={(e) => setMEnrollmentId(e.target.value)} required>
              <option value="">— 請揀學生 —</option>
              {enrollments.map((en) => (
                <option key={en.id} value={en.id}>
                  {en.student.name}（{en.student.studentNo}）· {en.course.name}
                  {en.courseClass ? ` / ${en.courseClass.name}` : ""}
                </option>
              ))}
            </select>
          </Field>
          <Field label="📅 原本堂日期">
            <input className={inputClass} type="date" value={mOriginalDate} onChange={(e) => setMOriginalDate(e.target.value)} />
          </Field>
          <Field label="📅 補堂日期 *">
            <input className={inputClass} type="date" value={mMakeupDate} onChange={(e) => setMMakeupDate(e.target.value)} required />
          </Field>
          <Field label="📝 備註" className="sm:col-span-2 lg:col-span-4">
            <input className={inputClass} value={mRemark} onChange={(e) => setMRemark(e.target.value)} placeholder="例如：補星期六上午班" />
          </Field>
        </div>
        <ErrorNote message={mError} />
        <SuccessNote message={mSuccess} />
        <Button type="submit" variant="primary" loading={scheduleM.isPending} icon={<Icon name="calendar" size={16} />}>
          📅 安排補堂
        </Button>
      </form>

      <div className={`${cardClass} overflow-hidden p-0`}>
        <h2 className="px-4 pt-4 font-semibold text-slate-900">🔁 補堂紀錄（{makeups.length}）</h2>
        {makeupsQ.isLoading ? (
          <p className="px-4 py-6 text-sm text-slate-500">載入中…</p>
        ) : makeupsQ.error ? (
          <p className="px-4 py-6 text-sm text-red-600">{friendlyError(makeupsQ.error)}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50">
                  <th className={thClass}>學生</th>
                  <th className={thClass}>報讀編號</th>
                  <th className={thClass}>原堂日期</th>
                  <th className={thClass}>補堂日期</th>
                  <th className={thClass}>狀態</th>
                  <th className={thClass}>備註</th>
                  <th className={thClass}>操作</th>
                </tr>
              </thead>
              <tbody>
                {makeups.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                      仲未有補堂安排。
                    </td>
                  </tr>
                ) : (
                  makeups.map((m) => (
                    <MakeupRow
                      key={m.id}
                      makeup={m}
                      onChanged={async () => {
                        await Promise.all([
                          makeupsQ.refetch(),
                          attendanceQ.refetch(),
                          summaryQ.refetch(),
                        ]);
                      }}
                    />
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
