"use client";

import { Fragment, useState, type FormEvent } from "react";
import { trpc } from "@/lib/trpc/client";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/icons";
import { formatDate, formatMoney, friendlyError } from "@/lib/display";
import {
  ENROLLMENT_STATUS_LABEL,
  ErrorNote,
  Field,
  PLAN_LABEL,
  SuccessNote,
  cardClass,
  inputClass,
  thClass,
  toNullable,
} from "@/components/education/shared";

type PlanType = "PER_LESSON" | "MONTHLY" | "PER_TERM";
type DiscountChoice = "DEFAULT" | "NONE" | "PERCENT" | "FIXED";
type EnrollmentStatus = "ACTIVE" | "PAUSED" | "COMPLETED" | "CANCELLED";

function todayString(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

type EnrollmentRow = {
  id: string;
  enrollmentNo: string;
  studentId: string;
  courseId: string;
  classId: string | null;
  guardianId: string | null;
  planType: PlanType;
  fee: string | number;
  discountType: "NONE" | "PERCENT" | "FIXED";
  discountValue: string | number;
  netFee: string | number;
  lessonsPerPeriod: number | null;
  termName: string | null;
  billingDay: number;
  startDate: Date | string;
  endDate: Date | string | null;
  status: EnrollmentStatus;
  student: { id: string; studentNo: string; name: string };
  course: { id: string; code: string; name: string };
  courseClass: { id: string; name: string } | null;
  guardian: { id: string; name: string } | null;
  party: { name: string };
};

type StudentOpt = {
  id: string;
  studentNo: string;
  name: string;
  guardians: Array<{
    isPrimary: boolean;
    guardian: { id: string; name: string; phone: string | null; whatsappPhone: string | null };
  }>;
};

type ClassOpt = { id: string; courseId: string; code: string; name: string };

function EnrollmentEditRow({
  en,
  students,
  classes,
  onChanged,
  onClose,
}: {
  en: EnrollmentRow;
  students: StudentOpt[];
  classes: ClassOpt[];
  onChanged: () => Promise<void>;
  onClose: () => void;
}) {
  const updateM = trpc.education.enrollment.update.useMutation();
  const deleteM = trpc.education.enrollment.delete.useMutation();
  const [status, setStatus] = useState<EnrollmentStatus>(en.status);
  const [fee, setFee] = useState(String(Number(en.fee)));
  const [discountType, setDiscountType] = useState<"NONE" | "PERCENT" | "FIXED">(en.discountType);
  const [discountValue, setDiscountValue] = useState(String(Number(en.discountValue)));
  const [lessons, setLessons] = useState(en.lessonsPerPeriod ? String(en.lessonsPerPeriod) : "");
  const [termName, setTermName] = useState(en.termName ?? "");
  const [billingDay, setBillingDay] = useState(String(en.billingDay));
  const [startDate, setStartDate] = useState(formatDate(en.startDate));
  const [endDate, setEndDate] = useState(en.endDate ? formatDate(en.endDate) : "");
  const [classId, setClassId] = useState(en.classId ?? "");
  const [guardianId, setGuardianId] = useState(en.guardianId ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const courseClasses = classes.filter((k) => k.courseId === en.courseId);
  const student = students.find((s) => s.id === en.studentId);
  const studentGuardians = student?.guardians ?? [];

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setBusy("save");
    try {
      const res = await updateM.mutateAsync({
        id: en.id,
        status,
        fee: fee.trim(),
        discountType,
        discountValue: discountType === "NONE" ? 0 : discountValue.trim() || 0,
        lessonsPerPeriod: lessons.trim() ? Number(lessons) : null,
        termName: toNullable(termName),
        billingDay: Number(billingDay) || 1,
        startDate,
        endDate: toNullable(endDate),
        classId: toNullable(classId),
        guardianId: toNullable(guardianId),
      });
      setSuccess(
        `✅ 已更新報讀 ${res.enrollment.enrollmentNo}：淨學費 ${formatMoney(res.enrollment.netFee)}、狀態 ${ENROLLMENT_STATUS_LABEL[res.enrollment.status] ?? res.enrollment.status}`,
      );
      await onChanged();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  async function onDelete() {
    if (!window.confirm(`🗑️ 確定刪除報讀紀錄 ${en.enrollmentNo}（${en.student.name} · ${en.course.name}）？`)) return;
    setError(null);
    setSuccess(null);
    setBusy("delete");
    try {
      await deleteM.mutateAsync({ id: en.id });
      await onChanged();
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <form onSubmit={onSave} className="space-y-3 rounded-xl border border-blue-200 bg-blue-50/40 p-4">
      <h3 className="font-semibold text-slate-900">
        ✏️ 編輯報讀：{en.enrollmentNo} · {en.student.name} · {en.course.name}
      </h3>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="📌 狀態">
          <select className={inputClass} value={status} onChange={(e) => setStatus(e.target.value as EnrollmentStatus)}>
            <option value="ACTIVE">🟢 生效中</option>
            <option value="PAUSED">⏸️ 暫停</option>
            <option value="COMPLETED">🏁 已完成</option>
            <option value="CANCELLED">🚫 已取消</option>
          </select>
        </Field>
        <Field label="💰 學費（$）">
          <input className={inputClass} inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} />
        </Field>
        <Field label="🏷️ 折扣類型">
          <select
            className={inputClass}
            value={discountType}
            onChange={(e) => setDiscountType(e.target.value as "NONE" | "PERCENT" | "FIXED")}
          >
            <option value="NONE">冇折扣</option>
            <option value="PERCENT">百分比折扣（%）</option>
            <option value="FIXED">定額折扣（$）</option>
          </select>
        </Field>
        {discountType !== "NONE" && (
          <Field label={discountType === "PERCENT" ? "💸 折扣百分比（1–100）" : "💸 折扣金額（$）"}>
            <input className={inputClass} inputMode="decimal" value={discountValue} onChange={(e) => setDiscountValue(e.target.value)} />
          </Field>
        )}
        <Field label="🔢 每期堂數">
          <input className={inputClass} type="number" min={1} value={lessons} onChange={(e) => setLessons(e.target.value)} />
        </Field>
        <Field label="🎒 學期名稱">
          <input className={inputClass} value={termName} onChange={(e) => setTermName(e.target.value)} />
        </Field>
        <Field label="📅 每月出單日（1–28）">
          <input className={inputClass} type="number" min={1} max={28} value={billingDay} onChange={(e) => setBillingDay(e.target.value)} />
        </Field>
        <Field label="📅 報讀開始日">
          <input className={inputClass} type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} required />
        </Field>
        <Field label="📅 報讀結束日">
          <input className={inputClass} type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
        </Field>
        <Field label="🏫 班別">
          <select className={inputClass} value={classId} onChange={(e) => setClassId(e.target.value)}>
            <option value="">— 未指定班別 —</option>
            {courseClasses.map((k) => (
              <option key={k.id} value={k.id}>
                {k.code} · {k.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="👨‍👩‍👧 付款家長">
          <select className={inputClass} value={guardianId} onChange={(e) => setGuardianId(e.target.value)}>
            <option value="">— 唔指定（沿用現有付款人） —</option>
            {studentGuardians.map((sg) => (
              <option key={sg.guardian.id} value={sg.guardian.id}>
                {sg.guardian.name}
                {sg.isPrimary ? " ⭐" : ""}
                {sg.guardian.phone ? ` · ${sg.guardian.phone}` : ""}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {error && <ErrorNote message={error} />}
      {success && <SuccessNote message={success} />}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" size="sm" loading={busy === "save"} disabled={busy !== null} icon={<Icon name="save" size={14} />}>
          💾 儲存報讀資料
        </Button>
        <Button type="button" variant="danger" size="sm" loading={busy === "delete"} disabled={busy !== null} onClick={onDelete} icon={<Icon name="trash" size={14} />}>
          🗑️ 刪除報讀
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          ✖️ 收埋
        </Button>
      </div>
    </form>
  );
}

export function EnrollmentsManager() {
  const studentsQ = trpc.education.student.list.useQuery({});
  const coursesQ = trpc.education.course.list.useQuery();
  const classesQ = trpc.education.class.list.useQuery({});
  const enrollmentsQ = trpc.education.enrollment.list.useQuery({});
  const balancesQ = trpc.education.enrollment.balances.useQuery({});
  const createM = trpc.education.enrollment.create.useMutation();

  const [studentId, setStudentId] = useState("");
  const [courseId, setCourseId] = useState("");
  const [classId, setClassId] = useState("");
  const [planType, setPlanType] = useState<PlanType>("MONTHLY");
  const [fee, setFee] = useState("");
  const [discountChoice, setDiscountChoice] = useState<DiscountChoice>("DEFAULT");
  const [discountValue, setDiscountValue] = useState("");
  const [lessons, setLessons] = useState("");
  const [termName, setTermName] = useState("");
  const [billingDay, setBillingDay] = useState("1");
  const [startDate, setStartDate] = useState(() => todayString());
  const [endDate, setEndDate] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  const students = (studentsQ.data?.students ?? []) as unknown as StudentOpt[];
  const courses = coursesQ.data?.courses ?? [];
  const classes = (classesQ.data?.classes ?? []) as unknown as ClassOpt[];
  const enrollments = (enrollmentsQ.data?.enrollments ?? []) as unknown as EnrollmentRow[];
  const balanceByEnrollment = new Map(
    (balancesQ.data?.balances ?? []).map((b) => [b.enrollmentId, b]),
  );

  const selectedCourse = courses.find((c) => c.id === courseId);
  const courseClasses = classes.filter((k) => k.courseId === courseId);

  function onCourseChange(nextId: string) {
    setCourseId(nextId);
    setClassId("");
    const course = courses.find((c) => c.id === nextId);
    if (course) setPlanType(course.planType as PlanType);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (!studentId) {
      setError("請揀學生");
      return;
    }
    if (!courseId) {
      setError("請揀課程");
      return;
    }
    if (!startDate) {
      setError("請填開始日期");
      return;
    }
    try {
      const res = await createM.mutateAsync({
        studentId,
        courseId,
        classId: toNullable(classId),
        planType,
        ...(fee.trim() ? { fee: fee.trim() } : {}),
        ...(discountChoice === "DEFAULT"
          ? {}
          : {
              discountType: discountChoice,
              discountValue: discountChoice === "NONE" ? 0 : discountValue.trim() || 0,
            }),
        lessonsPerPeriod: lessons.trim() ? Number(lessons) : null,
        termName: toNullable(termName),
        billingDay: Number(billingDay) || 1,
        startDate,
        endDate: toNullable(endDate),
      });
      setSuccess(
        `✅ 已為 ${res.enrollment.student.name} 報讀 ${res.enrollment.course.name}（${res.enrollment.enrollmentNo}），淨學費 ${formatMoney(res.enrollment.netFee)}`,
      );
      setStudentId("");
      setCourseId("");
      setClassId("");
      setFee("");
      setDiscountChoice("DEFAULT");
      setDiscountValue("");
      setLessons("");
      setTermName("");
      setBillingDay("1");
      setStartDate(todayString());
      setEndDate("");
      await Promise.all([enrollmentsQ.refetch(), balancesQ.refetch()]);
    } catch (err) {
      setError(friendlyError(err));
    }
  }

  async function refreshAll() {
    await Promise.all([enrollmentsQ.refetch(), balancesQ.refetch(), studentsQ.refetch()]);
  }

  return (
    <div className="space-y-4">
      <form onSubmit={onSubmit} className={cardClass}>
        <h2 className="font-semibold text-slate-900">➕ 新生報讀</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="🎓 學生 *">
            <select className={inputClass} value={studentId} onChange={(e) => setStudentId(e.target.value)} required>
              <option value="">— 請揀學生 —</option>
              {students.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.studentNo} · {s.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="📚 課程 *">
            <select className={inputClass} value={courseId} onChange={(e) => onCourseChange(e.target.value)} required>
              <option value="">— 請揀課程 —</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} · {c.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="🏫 班別" hint={courseId ? undefined : "揀咗課程先可以揀班別"}>
            <select
              className={inputClass}
              value={classId}
              onChange={(e) => setClassId(e.target.value)}
              disabled={!courseId || courseClasses.length === 0}
            >
              <option value="">— 未指定班別 —</option>
              {courseClasses.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.code} · {k.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="🗓️ 收費計劃">
            <select className={inputClass} value={planType} onChange={(e) => setPlanType(e.target.value as PlanType)}>
              <option value="PER_LESSON">📚 按堂收費</option>
              <option value="MONTHLY">🗓️ 月費</option>
              <option value="PER_TERM">🎒 學期收費</option>
            </select>
          </Field>
          <Field
            label="💰 學費（可留空跟課程）"
            hint={selectedCourse ? `課程預設：${formatMoney(selectedCourse.fee)}` : undefined}
          >
            <input
              className={inputClass}
              inputMode="decimal"
              value={fee}
              onChange={(e) => setFee(e.target.value)}
              placeholder={selectedCourse ? String(Number(selectedCourse.fee)) : "例如：1200"}
            />
          </Field>
          <Field label="🏷️ 折扣">
            <select
              className={inputClass}
              value={discountChoice}
              onChange={(e) => setDiscountChoice(e.target.value as DiscountChoice)}
            >
              <option value="DEFAULT">跟課程預設</option>
              <option value="NONE">冇折扣</option>
              <option value="PERCENT">百分比折扣（%）</option>
              <option value="FIXED">定額折扣（$）</option>
            </select>
          </Field>
          {(discountChoice === "PERCENT" || discountChoice === "FIXED") && (
            <Field label={discountChoice === "PERCENT" ? "💸 折扣百分比（1–100）" : "💸 折扣金額（$）"}>
              <input
                className={inputClass}
                inputMode="decimal"
                value={discountValue}
                onChange={(e) => setDiscountValue(e.target.value)}
                placeholder={discountChoice === "PERCENT" ? "例如：10" : "例如：100"}
              />
            </Field>
          )}
          {planType === "PER_LESSON" && (
            <Field label="🔢 每期堂數">
              <input
                className={inputClass}
                type="number"
                min={1}
                value={lessons}
                onChange={(e) => setLessons(e.target.value)}
                placeholder={selectedCourse?.lessonsPerTerm ? String(selectedCourse.lessonsPerTerm) : "例如：4"}
              />
            </Field>
          )}
          {planType === "PER_TERM" && (
            <Field label="🎒 學期名稱">
              <input className={inputClass} value={termName} onChange={(e) => setTermName(e.target.value)} placeholder="例如：2026 秋季" />
            </Field>
          )}
          <Field label="📅 每月出單日（1–28）">
            <input
              className={inputClass}
              type="number"
              min={1}
              max={28}
              value={billingDay}
              onChange={(e) => setBillingDay(e.target.value)}
            />
          </Field>
          <Field label="📅 報讀開始日 *">
            <input className={inputClass} type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} required />
          </Field>
          <Field label="📅 報讀結束日">
            <input className={inputClass} type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          </Field>
        </div>
        <ErrorNote message={error} />
        <SuccessNote message={success} />
        <Button type="submit" variant="primary" loading={createM.isPending} icon={<Icon name="save" size={16} />}>
          💾 確認報讀
        </Button>
      </form>

      <div className={`${cardClass} overflow-hidden p-0`}>
        <h2 className="px-4 pt-4 font-semibold text-slate-900">📝 報讀紀錄（{enrollments.length}）</h2>
        {enrollmentsQ.isLoading ? (
          <p className="px-4 py-6 text-sm text-slate-500">載入中…</p>
        ) : enrollmentsQ.error ? (
          <p className="px-4 py-6 text-sm text-red-600">{friendlyError(enrollmentsQ.error)}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50">
                  <th className={thClass}>報讀編號</th>
                  <th className={thClass}>學生</th>
                  <th className={thClass}>課程／班別</th>
                  <th className={thClass}>付款人</th>
                  <th className={thClass}>收費計劃</th>
                  <th className={thClass}>淨學費</th>
                  <th className={thClass}>📚 堂數餘額</th>
                  <th className={thClass}>出單日</th>
                  <th className={thClass}>報讀期</th>
                  <th className={thClass}>狀態</th>
                  <th className={thClass}>操作</th>
                </tr>
              </thead>
              <tbody>
                {enrollments.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="px-4 py-8 text-center text-slate-400">
                      仲未有報讀紀錄，用上面表格幫學生報讀第一個課程啦。
                    </td>
                  </tr>
                ) : (
                  enrollments.map((en) => (
                    <Fragment key={en.id}>
                      <tr className="border-b border-slate-100">
                        <td className="px-4 py-2 font-mono text-xs">{en.enrollmentNo}</td>
                        <td className="px-4 py-2">
                          <div className="font-medium text-slate-900">{en.student.name}</div>
                          <div className="font-mono text-[11px] text-slate-500">{en.student.studentNo}</div>
                        </td>
                        <td className="px-4 py-2 text-xs text-slate-600">
                          <div>{en.course.name}</div>
                          {en.courseClass && <div className="text-slate-400">{en.courseClass.name}</div>}
                        </td>
                        <td className="px-4 py-2 text-xs text-slate-600">
                          {en.guardian?.name ?? en.party.name}
                        </td>
                        <td className="px-4 py-2 text-xs">
                          <div>{PLAN_LABEL[en.planType] ?? en.planType}</div>
                          {en.termName && <div className="text-[11px] text-slate-500">🎒 {en.termName}</div>}
                          {en.lessonsPerPeriod && (
                            <div className="text-[11px] text-slate-500">🔢 {en.lessonsPerPeriod} 堂</div>
                          )}
                        </td>
                        <td className="px-4 py-2 font-mono text-xs">
                          <div>{formatMoney(en.netFee)}</div>
                          {Number(en.discountValue) > 0 && (
                            <div className="text-[11px] text-slate-400">
                              原價 {formatMoney(en.fee)} −{" "}
                              {en.discountType === "PERCENT"
                                ? `${Number(en.discountValue)}%`
                                : formatMoney(en.discountValue)}
                            </div>
                          )}
                        </td>
                        <td
                          className="px-4 py-2 text-xs"
                          title={
                            balanceByEnrollment.get(en.id)
                              ? `${balanceByEnrollment.get(en.id)?.quotaSource}；計數期間：${balanceByEnrollment.get(en.id)?.periodLabel}`
                              : undefined
                          }
                        >
                          {(() => {
                            const b = balanceByEnrollment.get(en.id);
                            if (!b) return <span className="text-slate-400">—</span>;
                            return (
                              <div className="space-y-1">
                                <div data-testid="enrollment-balance">
                                  {b.quota === null ? (
                                    <span className="text-slate-500">📚 額度未定</span>
                                  ) : (
                                    <span
                                      className={`inline-flex rounded-full border px-2 py-0.5 font-medium ${
                                        b.remaining !== null && b.remaining < 0
                                          ? "border-red-200 bg-red-50 text-red-700"
                                          : "border-indigo-200 bg-indigo-50 text-indigo-700"
                                      }`}
                                    >
                                      📚 剩餘 {b.remaining} / {b.quota} 堂
                                    </span>
                                  )}
                                  <div className="mt-0.5 text-[11px] text-slate-500">
                                    已用 {b.consumed}（出席／遲到／缺席／補堂）
                                  </div>
                                </div>
                                <div
                                  data-testid="enrollment-leave"
                                  className={
                                    b.leaveOverQuota
                                      ? "font-medium text-red-600"
                                      : "text-slate-600"
                                  }
                                >
                                  📝 請假 {b.leavesUsed} / {b.maxLeavePerTerm ?? "不限"}
                                  {b.leaveOverQuota ? " ⚠️ 已超額" : ""}
                                </div>
                              </div>
                            );
                          })()}
                        </td>
                        <td className="px-4 py-2 text-xs">每月 {en.billingDay} 號</td>
                        <td className="px-4 py-2 text-xs text-slate-500">
                          {formatDate(en.startDate)}
                          {en.endDate ? ` 至 ${formatDate(en.endDate)}` : ""}
                        </td>
                        <td className="px-4 py-2 text-xs">{ENROLLMENT_STATUS_LABEL[en.status] ?? en.status}</td>
                        <td className="px-4 py-2">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setEditingId(editingId === en.id ? null : en.id)}
                            icon={<Icon name="pen" size={14} />}
                          >
                            ✏️ 編輯
                          </Button>
                        </td>
                      </tr>
                      {editingId === en.id && (
                        <tr className="border-b border-slate-100">
                          <td colSpan={11} className="px-4 py-3">
                            <EnrollmentEditRow
                              en={en}
                              students={students}
                              classes={classes}
                              onChanged={refreshAll}
                              onClose={() => setEditingId(null)}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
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
