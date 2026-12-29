"use client";

import { useState, type FormEvent } from "react";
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

function todayString(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function EnrollmentsManager() {
  const studentsQ = trpc.education.student.list.useQuery({});
  const coursesQ = trpc.education.course.list.useQuery();
  const classesQ = trpc.education.class.list.useQuery({});
  const enrollmentsQ = trpc.education.enrollment.list.useQuery({});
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

  const students = studentsQ.data?.students ?? [];
  const courses = coursesQ.data?.courses ?? [];
  const classes = classesQ.data?.classes ?? [];
  const enrollments = enrollmentsQ.data?.enrollments ?? [];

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
      await enrollmentsQ.refetch();
    } catch (err) {
      setError(friendlyError(err));
    }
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
                  <th className={thClass}>出單日</th>
                  <th className={thClass}>報讀期</th>
                  <th className={thClass}>狀態</th>
                </tr>
              </thead>
              <tbody>
                {enrollments.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center text-slate-400">
                      仲未有報讀紀錄，用上面表格幫學生報讀第一個課程啦。
                    </td>
                  </tr>
                ) : (
                  enrollments.map((en) => (
                    <tr key={en.id} className="border-b border-slate-100">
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
                      <td className="px-4 py-2 text-xs">{PLAN_LABEL[en.planType] ?? en.planType}</td>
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
                      <td className="px-4 py-2 text-xs">每月 {en.billingDay} 號</td>
                      <td className="px-4 py-2 text-xs text-slate-500">
                        {formatDate(en.startDate)}
                        {en.endDate ? ` 至 ${formatDate(en.endDate)}` : ""}
                      </td>
                      <td className="px-4 py-2 text-xs">{ENROLLMENT_STATUS_LABEL[en.status] ?? en.status}</td>
                    </tr>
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
