"use client";

import { useState, type FormEvent } from "react";
import { trpc } from "@/lib/trpc/client";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/icons";
import { formatDate, formatMoney, friendlyError } from "@/lib/display";
import {
  ErrorNote,
  Field,
  PLAN_LABEL,
  SuccessNote,
  WEEKDAY_LABEL,
  cardClass,
  downloadBase64Pdf,
  inputClass,
  thClass,
  toNullable,
} from "@/components/education/shared";

type PlanType = "PER_LESSON" | "MONTHLY" | "PER_TERM";
type DiscountType = "NONE" | "PERCENT" | "FIXED";

type ScheduleRow = { weekday: number; startTime: string; endTime: string };

function scheduleText(schedules: Array<{ weekday: number; startTime: string; endTime: string }>): string {
  if (schedules.length === 0) return "未設定時間表";
  return schedules
    .map((s) => `${WEEKDAY_LABEL[s.weekday] ?? `星期${s.weekday}`} ${s.startTime}–${s.endTime}`)
    .join("；");
}

export function CoursesManager() {
  const utils = trpc.useUtils();
  const coursesQ = trpc.education.course.list.useQuery();
  const classesQ = trpc.education.class.list.useQuery({});
  const tutorsQ = trpc.education.tutor.list.useQuery();
  const createCourseM = trpc.education.course.create.useMutation();
  const createClassM = trpc.education.class.create.useMutation();

  // ---- course form ----
  const [cName, setCName] = useState("");
  const [cCode, setCCode] = useState("");
  const [cSubject, setCSubject] = useState("");
  const [cPlan, setCPlan] = useState<PlanType>("MONTHLY");
  const [cFee, setCFee] = useState("");
  const [cLessons, setCLessons] = useState("");
  const [cTermName, setCTermName] = useState("");
  const [cDiscountType, setCDiscountType] = useState<DiscountType>("NONE");
  const [cDiscountValue, setCDiscountValue] = useState("");
  const [cAccount, setCAccount] = useState("4101");

  // ---- class form ----
  const [kCourseId, setKCourseId] = useState("");
  const [kName, setKName] = useState("");
  const [kCode, setKCode] = useState("");
  const [kTutorId, setKTutorId] = useState("");
  const [kRoom, setKRoom] = useState("");
  const [kCapacity, setKCapacity] = useState("");
  const [kStartDate, setKStartDate] = useState("");
  const [kEndDate, setKEndDate] = useState("");
  const [kSchedules, setKSchedules] = useState<ScheduleRow[]>([]);

  const [courseError, setCourseError] = useState<string | null>(null);
  const [courseSuccess, setCourseSuccess] = useState<string | null>(null);
  const [classError, setClassError] = useState<string | null>(null);
  const [classSuccess, setClassSuccess] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  const courses = coursesQ.data?.courses ?? [];
  const classes = classesQ.data?.classes ?? [];
  const tutors = tutorsQ.data?.tutors ?? [];

  async function onCreateCourse(e: FormEvent) {
    e.preventDefault();
    setCourseError(null);
    setCourseSuccess(null);
    if (!cName.trim()) {
      setCourseError("請填課程名稱");
      return;
    }
    if (!cFee.trim()) {
      setCourseError("請填學費");
      return;
    }
    try {
      const res = await createCourseM.mutateAsync({
        name: cName.trim(),
        code: toNullable(cCode),
        subject: toNullable(cSubject),
        planType: cPlan,
        fee: cFee.trim(),
        lessonsPerTerm: cLessons.trim() ? Number(cLessons) : null,
        termName: cPlan === "PER_TERM" ? toNullable(cTermName) : null,
        discountType: cDiscountType,
        discountValue: cDiscountType === "NONE" ? 0 : cDiscountValue.trim() || 0,
        revenueAccountCode: toNullable(cAccount),
      });
      setCourseSuccess(`✅ 已新增課程 ${res.course.name}（${res.course.code}）`);
      setCName("");
      setCCode("");
      setCSubject("");
      setCFee("");
      setCLessons("");
      setCTermName("");
      setCDiscountType("NONE");
      setCDiscountValue("");
      await Promise.all([coursesQ.refetch(), utils.education.course.list.invalidate()]);
    } catch (err) {
      setCourseError(friendlyError(err));
    }
  }

  async function onCreateClass(e: FormEvent) {
    e.preventDefault();
    setClassError(null);
    setClassSuccess(null);
    if (!kCourseId) {
      setClassError("請揀課程");
      return;
    }
    if (!kName.trim()) {
      setClassError("請填班別名稱");
      return;
    }
    try {
      const res = await createClassM.mutateAsync({
        courseId: kCourseId,
        name: kName.trim(),
        code: toNullable(kCode),
        tutorId: toNullable(kTutorId),
        room: toNullable(kRoom),
        capacity: kCapacity.trim() ? Number(kCapacity) : null,
        startDate: toNullable(kStartDate),
        endDate: toNullable(kEndDate),
        schedules: kSchedules,
      });
      setClassSuccess(`✅ 已新增班別 ${res.class.name}（${res.class.code}）`);
      setKName("");
      setKCode("");
      setKTutorId("");
      setKRoom("");
      setKCapacity("");
      setKStartDate("");
      setKEndDate("");
      setKSchedules([]);
      await classesQ.refetch();
    } catch (err) {
      setClassError(friendlyError(err));
    }
  }

  function addScheduleRow() {
    setKSchedules((rows) => [...rows, { weekday: 1, startTime: "16:00", endTime: "17:00" }]);
  }

  function updateSchedule(index: number, patch: Partial<ScheduleRow>) {
    setKSchedules((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  function removeSchedule(index: number) {
    setKSchedules((rows) => rows.filter((_, i) => i !== index));
  }

  async function downloadTimetable() {
    setPdfError(null);
    setPdfBusy(true);
    try {
      const res = await utils.client.education.timetable.pdf.query({});
      downloadBase64Pdf(res.filename, res.pdfBase64);
    } catch (err) {
      setPdfError(friendlyError(err));
    } finally {
      setPdfBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* 課程 */}
      <form onSubmit={onCreateCourse} className={cardClass}>
        <h2 className="font-semibold text-slate-900">➕ 新增課程</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="📚 課程名稱 *">
            <input className={inputClass} value={cName} onChange={(e) => setCName(e.target.value)} placeholder="例如：中一數學補習班" required />
          </Field>
          <Field label="🏷️ 課程編號" hint="留空會自動產生（CRS-001…）">
            <input className={inputClass} value={cCode} onChange={(e) => setCCode(e.target.value)} placeholder="例如：MATH-S1" />
          </Field>
          <Field label="📖 科目">
            <input className={inputClass} value={cSubject} onChange={(e) => setCSubject(e.target.value)} placeholder="例如：數學" />
          </Field>
          <Field label="💳 收入科目" hint="學費入帳嘅收入科目（預設 4101）">
            <input className={inputClass} value={cAccount} onChange={(e) => setCAccount(e.target.value)} placeholder="4101" />
          </Field>
          <Field label="🗓️ 收費計劃">
            <select className={inputClass} value={cPlan} onChange={(e) => setCPlan(e.target.value as PlanType)}>
              <option value="PER_LESSON">📚 按堂收費</option>
              <option value="MONTHLY">🗓️ 月費</option>
              <option value="PER_TERM">🎒 學期收費</option>
            </select>
          </Field>
          <Field label={cPlan === "PER_LESSON" ? "💰 每堂學費（$）*" : "💰 每期學費（$）*"}>
            <input className={inputClass} inputMode="decimal" value={cFee} onChange={(e) => setCFee(e.target.value)} placeholder="例如：350" required />
          </Field>
          {cPlan !== "MONTHLY" && (
            <Field label={cPlan === "PER_LESSON" ? "🔢 每期堂數" : "🔢 每學期堂數"}>
              <input className={inputClass} type="number" min={1} value={cLessons} onChange={(e) => setCLessons(e.target.value)} placeholder="例如：4" />
            </Field>
          )}
          {cPlan === "PER_TERM" && (
            <Field label="🎒 學期名稱">
              <input className={inputClass} value={cTermName} onChange={(e) => setCTermName(e.target.value)} placeholder="例如：2026 秋季" />
            </Field>
          )}
          <Field label="🏷️ 折扣類型">
            <select className={inputClass} value={cDiscountType} onChange={(e) => setCDiscountType(e.target.value as DiscountType)}>
              <option value="NONE">冇折扣</option>
              <option value="PERCENT">百分比折扣（%）</option>
              <option value="FIXED">定額折扣（$）</option>
            </select>
          </Field>
          {cDiscountType !== "NONE" && (
            <Field label={cDiscountType === "PERCENT" ? "💸 折扣百分比（1–100）" : "💸 折扣金額（$）"}>
              <input className={inputClass} inputMode="decimal" value={cDiscountValue} onChange={(e) => setCDiscountValue(e.target.value)} placeholder={cDiscountType === "PERCENT" ? "例如：10" : "例如：100"} />
            </Field>
          )}
        </div>
        <ErrorNote message={courseError} />
        <SuccessNote message={courseSuccess} />
        <Button type="submit" variant="primary" loading={createCourseM.isPending} icon={<Icon name="save" size={16} />}>
          💾 儲存課程
        </Button>
      </form>

      <div className={`${cardClass} overflow-hidden p-0`}>
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4">
          <h2 className="font-semibold text-slate-900">📚 課程一覽（{courses.length}）</h2>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              loading={pdfBusy}
              onClick={downloadTimetable}
              icon={<Icon name="calendar" size={14} />}
            >
              📅 下載班別時間表 PDF
            </Button>
          </div>
        </div>
        {pdfError && <div className="px-4 pt-2"><ErrorNote message={pdfError} /></div>}
        {coursesQ.isLoading ? (
          <p className="px-4 py-6 text-sm text-slate-500">載入中…</p>
        ) : coursesQ.error ? (
          <p className="px-4 py-6 text-sm text-red-600">{friendlyError(coursesQ.error)}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50">
                  <th className={thClass}>編號</th>
                  <th className={thClass}>課程</th>
                  <th className={thClass}>收費計劃</th>
                  <th className={thClass}>學費</th>
                  <th className={thClass}>折扣</th>
                  <th className={thClass}>收入科目</th>
                  <th className={thClass}>班別</th>
                  <th className={thClass}>報讀</th>
                </tr>
              </thead>
              <tbody>
                {courses.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                      仲未有課程，用上面表格新增第一個啦。
                    </td>
                  </tr>
                ) : (
                  courses.map((c) => (
                    <tr key={c.id} className="border-b border-slate-100">
                      <td className="px-4 py-2 font-mono text-xs">{c.code}</td>
                      <td className="px-4 py-2">
                        <div className="font-medium text-slate-900">{c.name}</div>
                        {c.subject && <div className="text-xs text-slate-500">{c.subject}</div>}
                      </td>
                      <td className="px-4 py-2 text-xs">{PLAN_LABEL[c.planType] ?? c.planType}</td>
                      <td className="px-4 py-2 font-mono text-xs">
                        {formatMoney(c.fee)}
                        {c.planType === "PER_LESSON" && c.lessonsPerTerm ? ` × ${c.lessonsPerTerm} 堂` : ""}
                      </td>
                      <td className="px-4 py-2 text-xs text-slate-600">
                        {c.defaultDiscountType === "NONE"
                          ? "—"
                          : c.defaultDiscountType === "PERCENT"
                            ? `${Number(c.defaultDiscountValue)}%`
                            : formatMoney(c.defaultDiscountValue)}
                      </td>
                      <td className="px-4 py-2 font-mono text-xs">{c.revenueAccountCode}</td>
                      <td className="px-4 py-2 text-xs">{c._count.classes}</td>
                      <td className="px-4 py-2 text-xs">{c._count.enrollments}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 班別 */}
      <form onSubmit={onCreateClass} className={cardClass}>
        <h2 className="font-semibold text-slate-900">➕ 新增班別</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="📚 所屬課程 *">
            <select className={inputClass} value={kCourseId} onChange={(e) => setKCourseId(e.target.value)} required>
              <option value="">— 請揀課程 —</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} · {c.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="🏫 班別名稱 *">
            <input className={inputClass} value={kName} onChange={(e) => setKName(e.target.value)} placeholder="例如：中一數學 A 班" required />
          </Field>
          <Field label="🏷️ 班別編號" hint="留空會自動產生（CLS-001…）">
            <input className={inputClass} value={kCode} onChange={(e) => setKCode(e.target.value)} placeholder="例如：MATH-S1-A" />
          </Field>
          <Field label="🧑‍🏫 導師">
            <select className={inputClass} value={kTutorId} onChange={(e) => setKTutorId(e.target.value)}>
              <option value="">— 未指定 —</option>
              {tutors.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.tutorNo} · {t.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="🚪 房間／地點">
            <input className={inputClass} value={kRoom} onChange={(e) => setKRoom(e.target.value)} placeholder="例如：1 號課室" />
          </Field>
          <Field label="👥 名額">
            <input className={inputClass} type="number" min={1} value={kCapacity} onChange={(e) => setKCapacity(e.target.value)} placeholder="例如：12" />
          </Field>
          <Field label="📅 開始日期">
            <input className={inputClass} type="date" value={kStartDate} onChange={(e) => setKStartDate(e.target.value)} />
          </Field>
          <Field label="📅 結束日期">
            <input className={inputClass} type="date" value={kEndDate} onChange={(e) => setKEndDate(e.target.value)} />
          </Field>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-600">🗓️ 上課時間表</span>
            <Button
              variant="secondary"
              size="sm"
              onClick={addScheduleRow}
              icon={<Icon name="plus" size={14} />}
            >
              ➕ 加一節時間
            </Button>
          </div>
          {kSchedules.length === 0 ? (
            <p className="text-xs text-slate-400">未設定時間表（可以之後再喺時間表 PDF 見到「未設定時間表」）。</p>
          ) : (
            <div className="space-y-2">
              {kSchedules.map((row, i) => (
                <div key={i} className="flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2">
                  <Field label="星期" className="w-32">
                    <select
                      className={inputClass}
                      value={row.weekday}
                      onChange={(e) => updateSchedule(i, { weekday: Number(e.target.value) })}
                    >
                      {WEEKDAY_LABEL.map((label, idx) => (
                        <option key={idx} value={idx}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="開始時間" className="w-32">
                    <input
                      className={inputClass}
                      type="time"
                      value={row.startTime}
                      onChange={(e) => updateSchedule(i, { startTime: e.target.value })}
                    />
                  </Field>
                  <Field label="結束時間" className="w-32">
                    <input
                      className={inputClass}
                      type="time"
                      value={row.endTime}
                      onChange={(e) => updateSchedule(i, { endTime: e.target.value })}
                    />
                  </Field>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => removeSchedule(i)}
                    icon={<Icon name="trash" size={14} />}
                  >
                    🗑️ 移除
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>

        <ErrorNote message={classError} />
        <SuccessNote message={classSuccess} />
        <Button type="submit" variant="primary" loading={createClassM.isPending} icon={<Icon name="save" size={16} />}>
          💾 儲存班別
        </Button>
      </form>

      <div className={`${cardClass} overflow-hidden p-0`}>
        <h2 className="px-4 pt-4 font-semibold text-slate-900">🏫 班別一覽（{classes.length}）</h2>
        {classesQ.isLoading ? (
          <p className="px-4 py-6 text-sm text-slate-500">載入中…</p>
        ) : classesQ.error ? (
          <p className="px-4 py-6 text-sm text-red-600">{friendlyError(classesQ.error)}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50">
                  <th className={thClass}>編號</th>
                  <th className={thClass}>班別</th>
                  <th className={thClass}>課程</th>
                  <th className={thClass}>導師</th>
                  <th className={thClass}>房間</th>
                  <th className={thClass}>名額</th>
                  <th className={thClass}>時間表</th>
                  <th className={thClass}>日期</th>
                </tr>
              </thead>
              <tbody>
                {classes.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                      仲未有班別，用上面表格新增第一個啦。
                    </td>
                  </tr>
                ) : (
                  classes.map((k) => (
                    <tr key={k.id} className="border-b border-slate-100">
                      <td className="px-4 py-2 font-mono text-xs">{k.code}</td>
                      <td className="px-4 py-2 font-medium text-slate-900">{k.name}</td>
                      <td className="px-4 py-2 text-xs text-slate-600">
                        {k.course.code} · {k.course.name}
                      </td>
                      <td className="px-4 py-2 text-xs text-slate-600">{k.tutor?.name ?? "—"}</td>
                      <td className="px-4 py-2 text-xs text-slate-600">{k.room ?? "—"}</td>
                      <td className="px-4 py-2 text-xs">{k.capacity ?? "—"}</td>
                      <td className="px-4 py-2 text-xs text-slate-600">{scheduleText(k.schedules)}</td>
                      <td className="px-4 py-2 text-xs text-slate-500">
                        {k.startDate ? formatDate(k.startDate) : "—"}
                        {k.endDate ? ` 至 ${formatDate(k.endDate)}` : ""}
                      </td>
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
