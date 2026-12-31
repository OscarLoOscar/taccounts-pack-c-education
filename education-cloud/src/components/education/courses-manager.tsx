"use client";

import { Fragment, useState, type FormEvent } from "react";
import { trpc } from "@/lib/trpc/client";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/icons";
import { formatDate, formatMoney, friendlyError } from "@/lib/display";
import { CLASS_ROOMS, canonicalizeRoom, classDisplayName } from "@/lib/class-timetable";
import {
  ErrorNote,
  Field,
  PLAN_LABEL,
  StatusBadge,
  SuccessNote,
  WEEKDAY_LABEL,
  activeStatusClass,
  activeStatusLabel,
  cardClass,
  downloadBase64Pdf,
  inputClass,
  thClass,
  toNullable,
} from "@/components/education/shared";

type PlanType = "PER_LESSON" | "MONTHLY" | "PER_TERM";
type DiscountType = "NONE" | "PERCENT" | "FIXED";

type ScheduleRow = { weekday: number; startTime: string; endTime: string };
type ClassScheduleRow = { id: string; weekday: number; startTime: string; endTime: string };

type CourseRow = {
  id: string;
  code: string;
  name: string;
  description: string | null;
  subject: string | null;
  planType: PlanType;
  fee: string | number;
  lessonsPerTerm: number | null;
  maxLeavePerTerm: number | null;
  termName: string | null;
  defaultDiscountType: DiscountType;
  defaultDiscountValue: string | number;
  revenueAccountCode: string;
  status: string;
  _count: { classes: number; enrollments: number };
};

type ClassRow = {
  id: string;
  courseId: string;
  code: string;
  name: string;
  tutorId: string | null;
  room: string | null;
  kind?: string | null;
  capacity: number | null;
  startDate: Date | string | null;
  endDate: Date | string | null;
  status: string;
  course: { id: string; code: string; name: string };
  tutor: { id: string; name: string } | null;
  schedules: ClassScheduleRow[];
  _count: { enrollments: number };
};

type TutorOption = { id: string; tutorNo: string; name: string; status: string };

function scheduleText(schedules: Array<{ weekday: number; startTime: string; endTime: string }>): string {
  if (schedules.length === 0) return "未設定時間表";
  return schedules
    .map((s) => `${WEEKDAY_LABEL[s.weekday] ?? `星期${s.weekday}`} ${s.startTime}–${s.endTime}`)
    .join("；");
}

function dateInputValue(value: Date | string | null): string {
  return value ? formatDate(value) : "";
}

// ---------- 課程編輯 ----------

function CourseEditRow({
  course,
  onChanged,
  onClose,
}: {
  course: CourseRow;
  onChanged: () => Promise<void>;
  onClose: () => void;
}) {
  const updateM = trpc.education.course.update.useMutation();
  const deleteM = trpc.education.course.delete.useMutation();
  const [name, setName] = useState(course.name);
  const [code, setCode] = useState(course.code);
  const [subject, setSubject] = useState(course.subject ?? "");
  const [description, setDescription] = useState(course.description ?? "");
  const [planType, setPlanType] = useState<PlanType>(course.planType);
  const [fee, setFee] = useState(String(Number(course.fee)));
  const [lessons, setLessons] = useState(course.lessonsPerTerm ? String(course.lessonsPerTerm) : "");
  const [maxLeave, setMaxLeave] = useState(
    course.maxLeavePerTerm !== null && course.maxLeavePerTerm !== undefined
      ? String(course.maxLeavePerTerm)
      : "",
  );
  const [termName, setTermName] = useState(course.termName ?? "");
  const [discountType, setDiscountType] = useState<DiscountType>(course.defaultDiscountType);
  const [discountValue, setDiscountValue] = useState(String(Number(course.defaultDiscountValue)));
  const [account, setAccount] = useState(course.revenueAccountCode);
  const [status, setStatus] = useState(course.status || "active");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (!name.trim()) {
      setError("請填課程名稱");
      return;
    }
    if (!fee.trim()) {
      setError("請填學費");
      return;
    }
    setBusy("save");
    try {
      const res = await updateM.mutateAsync({
        id: course.id,
        name: name.trim(),
        code: toNullable(code),
        subject: toNullable(subject),
        description: toNullable(description),
        planType,
        fee: fee.trim(),
        lessonsPerTerm: lessons.trim() ? Number(lessons) : null,
        maxLeavePerTerm: maxLeave.trim() ? Number(maxLeave) : null,
        termName: planType === "PER_TERM" ? toNullable(termName) : null,
        discountType,
        discountValue: discountType === "NONE" ? 0 : discountValue.trim() || 0,
        revenueAccountCode: toNullable(account),
        status: status as "active" | "inactive",
      });
      setSuccess(`✅ 已更新課程 ${res.course.name}（${res.course.code}）`);
      await onChanged();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  async function onDelete() {
    if (!window.confirm(`🗑️ 確定刪除課程 ${course.name}（${course.code}）？`)) return;
    setError(null);
    setSuccess(null);
    setBusy("delete");
    try {
      await deleteM.mutateAsync({ id: course.id });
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
        ✏️ 編輯課程：{course.name}（{course.code}）
      </h3>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="📚 課程名稱 *">
          <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required />
        </Field>
        <Field label="🏷️ 課程編號">
          <input className={inputClass} value={code} onChange={(e) => setCode(e.target.value)} />
        </Field>
        <Field label="📖 科目">
          <input className={inputClass} value={subject} onChange={(e) => setSubject(e.target.value)} />
        </Field>
        <Field label="💳 收入科目">
          <input className={inputClass} value={account} onChange={(e) => setAccount(e.target.value)} />
        </Field>
        <Field label="📝 課程簡介" className="sm:col-span-2 lg:col-span-4">
          <textarea className={inputClass} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label="🗓️ 收費計劃">
          <select className={inputClass} value={planType} onChange={(e) => setPlanType(e.target.value as PlanType)}>
            <option value="PER_LESSON">📚 按堂收費</option>
            <option value="MONTHLY">🗓️ 月費</option>
            <option value="PER_TERM">🎒 學期收費</option>
          </select>
        </Field>
        <Field label={planType === "PER_LESSON" ? "💰 每堂學費（$）*" : "💰 每期學費（$）*"}>
          <input className={inputClass} inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} required />
        </Field>
        {planType !== "MONTHLY" && (
          <Field label={planType === "PER_LESSON" ? "🔢 每期堂數" : "🔢 每學期堂數"}>
            <input className={inputClass} type="number" min={1} value={lessons} onChange={(e) => setLessons(e.target.value)} />
          </Field>
        )}
        {planType === "PER_TERM" && (
          <Field label="🎒 學期名稱">
            <input className={inputClass} value={termName} onChange={(e) => setTermName(e.target.value)} />
          </Field>
        )}
        <Field label="📝 每期請假上限（留空＝不限）">
          <input
            className={inputClass}
            type="number"
            min={0}
            value={maxLeave}
            onChange={(e) => setMaxLeave(e.target.value)}
            placeholder="例如：2"
            data-testid="course-edit-max-leave"
          />
        </Field>
        <Field label="🏷️ 折扣類型">
          <select className={inputClass} value={discountType} onChange={(e) => setDiscountType(e.target.value as DiscountType)}>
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
        <Field label="📌 課程狀態">
          <select className={inputClass} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="active">🟢 生效中</option>
            <option value="inactive">⏸️ 已停用</option>
          </select>
        </Field>
      </div>
      {error && <ErrorNote message={error} />}
      {success && <SuccessNote message={success} />}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" size="sm" loading={busy === "save"} disabled={busy !== null} icon={<Icon name="save" size={14} />}>
          💾 儲存課程
        </Button>
        <Button type="button" variant="danger" size="sm" loading={busy === "delete"} disabled={busy !== null} onClick={onDelete} icon={<Icon name="trash" size={14} />}>
          🗑️ 刪除課程
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          ✖️ 收埋
        </Button>
      </div>
    </form>
  );
}

// ---------- 每週循環時間編輯 ----------

function WeeklyScheduleEditor({
  cls,
  onChanged,
}: {
  cls: ClassRow;
  onChanged: () => Promise<void>;
}) {
  const updateM = trpc.education.schedule.update.useMutation();
  const createM = trpc.education.schedule.create.useMutation();
  const deleteM = trpc.education.schedule.delete.useMutation();

  const [drafts, setDrafts] = useState<Record<string, { weekday: number; startTime: string; endTime: string }>>(
    () => Object.fromEntries(cls.schedules.map((s) => [s.id, { weekday: s.weekday, startTime: s.startTime, endTime: s.endTime }])),
  );
  const [newRows, setNewRows] = useState<ScheduleRow[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function run(label: string, fn: () => Promise<string>) {
    setError(null);
    setSuccess(null);
    setBusy(label);
    try {
      const msg = await fn();
      setSuccess(msg);
      await onChanged();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  async function onSaveSchedule(s: ClassScheduleRow) {
    const draft = drafts[s.id] ?? { weekday: s.weekday, startTime: s.startTime, endTime: s.endTime };
    await run(`save-${s.id}`, async () => {
      await updateM.mutateAsync({
        scheduleId: s.id,
        weekday: draft.weekday,
        startTime: draft.startTime,
        endTime: draft.endTime,
      });
      return `✅ 已更新每週時間：${WEEKDAY_LABEL[draft.weekday]} ${draft.startTime}–${draft.endTime}`;
    });
  }

  async function onDeleteSchedule(s: ClassScheduleRow) {
    if (!window.confirm(`🗑️ 確定刪除呢節每週時間（${WEEKDAY_LABEL[s.weekday]} ${s.startTime}–${s.endTime}）？`)) return;
    await run(`delete-${s.id}`, async () => {
      await deleteM.mutateAsync({ scheduleId: s.id });
      return `🗑️ 已刪除每週時間（${WEEKDAY_LABEL[s.weekday]} ${s.startTime}–${s.endTime}）`;
    });
  }

  async function onCreateSchedule(index: number) {
    const row = newRows[index];
    if (!row) return;
    await run(`create-${index}`, async () => {
      await createM.mutateAsync({
        classId: cls.id,
        weekday: row.weekday,
        startTime: row.startTime,
        endTime: row.endTime,
        room: cls.room,
      });
      setNewRows((rows) => rows.filter((_, i) => i !== index));
      return `➕ 已新增每週時間：${WEEKDAY_LABEL[row.weekday]} ${row.startTime}–${row.endTime}`;
    });
  }

  return (
    <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/40 p-4">
      <h3 className="font-semibold text-slate-900">
        🗓️ 每週循環時間：{cls.course.name}／{cls.name}（{cls.code}）
      </h3>
      <p className="text-xs text-amber-800">
        ⚠️ 呢度改嘅係每週循環時間表，會套用到將來所有對應星期嘅日子；月曆入面已設定嘅單日例外（改期／改時間／取消）會保留自己嘅設定。
      </p>
      {cls.schedules.length === 0 ? (
        <p className="text-xs text-slate-500">呢個班別未設定每週時間。</p>
      ) : (
        <div className="space-y-2">
          {cls.schedules.map((s) => {
            const draft = drafts[s.id] ?? { weekday: s.weekday, startTime: s.startTime, endTime: s.endTime };
            const dirty =
              draft.weekday !== s.weekday ||
              draft.startTime !== s.startTime ||
              draft.endTime !== s.endTime;
            return (
              <div key={s.id} className="flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 bg-white p-2">
                <Field label="星期" className="w-32">
                  <select
                    className={inputClass}
                    value={draft.weekday}
                    onChange={(e) =>
                      setDrafts((d) => ({ ...d, [s.id]: { ...draft, weekday: Number(e.target.value) } }))
                    }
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
                    value={draft.startTime}
                    onChange={(e) =>
                      setDrafts((d) => ({ ...d, [s.id]: { ...draft, startTime: e.target.value } }))
                    }
                  />
                </Field>
                <Field label="結束時間" className="w-32">
                  <input
                    className={inputClass}
                    type="time"
                    value={draft.endTime}
                    onChange={(e) =>
                      setDrafts((d) => ({ ...d, [s.id]: { ...draft, endTime: e.target.value } }))
                    }
                  />
                </Field>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  loading={busy === `save-${s.id}`}
                  disabled={busy !== null || !dirty}
                  onClick={() => onSaveSchedule(s)}
                  icon={<Icon name="save" size={14} />}
                >
                  💾 儲存
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  loading={busy === `delete-${s.id}`}
                  disabled={busy !== null}
                  onClick={() => onDeleteSchedule(s)}
                  icon={<Icon name="trash" size={14} />}
                >
                  🗑️ 刪除
                </Button>
              </div>
            );
          })}
        </div>
      )}
      {newRows.length > 0 && (
        <div className="space-y-2">
          {newRows.map((row, i) => (
            <div key={i} className="flex flex-wrap items-end gap-2 rounded-lg border border-blue-200 bg-white p-2">
              <Field label="星期" className="w-32">
                <select
                  className={inputClass}
                  value={row.weekday}
                  onChange={(e) =>
                    setNewRows((rows) => rows.map((r, idx) => (idx === i ? { ...r, weekday: Number(e.target.value) } : r)))
                  }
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
                  onChange={(e) =>
                    setNewRows((rows) => rows.map((r, idx) => (idx === i ? { ...r, startTime: e.target.value } : r)))
                  }
                />
              </Field>
              <Field label="結束時間" className="w-32">
                <input
                  className={inputClass}
                  type="time"
                  value={row.endTime}
                  onChange={(e) =>
                    setNewRows((rows) => rows.map((r, idx) => (idx === i ? { ...r, endTime: e.target.value } : r)))
                  }
                />
              </Field>
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={busy === `create-${i}`}
                disabled={busy !== null}
                onClick={() => onCreateSchedule(i)}
                icon={<Icon name="plus" size={14} />}
              >
                ➕ 新增
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy !== null}
                onClick={() => setNewRows((rows) => rows.filter((_, idx) => idx !== i))}
              >
                ✖️ 取消
              </Button>
            </div>
          ))}
        </div>
      )}
      {error && <ErrorNote message={error} />}
      {success && <SuccessNote message={success} />}
      <div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => setNewRows((rows) => [...rows, { weekday: 1, startTime: "16:00", endTime: "17:00" }])}
          icon={<Icon name="plus" size={14} />}
        >
          ➕ 加多一節每週時間
        </Button>
      </div>
    </div>
  );
}

// ---------- 班別編輯 ----------

function ClassEditRow({
  cls,
  tutors,
  onChanged,
  onClose,
}: {
  cls: ClassRow;
  tutors: TutorOption[];
  onChanged: () => Promise<void>;
  onClose: () => void;
}) {
  const updateM = trpc.education.class.update.useMutation();
  const deleteM = trpc.education.class.delete.useMutation();
  const [name, setName] = useState(cls.name);
  const [code, setCode] = useState(cls.code);
  const [tutorId, setTutorId] = useState(cls.tutorId ?? "");
  const [room, setRoom] = useState(canonicalizeRoom(cls.room) ?? "Room 1");
  const [kind, setKind] = useState(cls.kind === "practice" ? "practice" : "regular");
  const [capacity, setCapacity] = useState(cls.capacity ? String(cls.capacity) : "");
  const [startDate, setStartDate] = useState(dateInputValue(cls.startDate));
  const [endDate, setEndDate] = useState(dateInputValue(cls.endDate));
  const [status, setStatus] = useState(cls.status || "active");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (!name.trim()) {
      setError("請填班別名稱");
      return;
    }
    setBusy("save");
    try {
      const res = await updateM.mutateAsync({
        id: cls.id,
        name: name.trim(),
        code: toNullable(code),
        tutorId: toNullable(tutorId),
        room,
        kind: kind as "regular" | "practice",
        capacity: capacity.trim() ? Number(capacity) : null,
        startDate: toNullable(startDate),
        endDate: toNullable(endDate),
        status: status as "active" | "inactive",
      });
      setSuccess(`✅ 已更新班別 ${res.class.name}（${res.class.code}）`);
      await onChanged();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  async function onDelete() {
    if (!window.confirm(`🗑️ 確定刪除班別 ${cls.name}（${cls.code}）？每週時間同單日落堂會一齊刪除。`)) return;
    setError(null);
    setSuccess(null);
    setBusy("delete");
    try {
      await deleteM.mutateAsync({ id: cls.id });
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
        ✏️ 編輯班別：{cls.course.code} · {cls.name}（{cls.code}）
      </h3>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="🏫 班別名稱 *">
          <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required />
        </Field>
        <Field label="🏷️ 班別編號">
          <input className={inputClass} value={code} onChange={(e) => setCode(e.target.value)} />
        </Field>
        <Field label="🧑‍🏫 導師">
          <select className={inputClass} value={tutorId} onChange={(e) => setTutorId(e.target.value)}>
            <option value="">— 未指定 —</option>
            {tutors.map((t) => (
              <option key={t.id} value={t.id}>
                {t.tutorNo} · {t.name}
                {t.status !== "active" ? "（已停用）" : ""}
              </option>
            ))}
          </select>
        </Field>
        <Field label="🚪 房間">
          <select
            className={inputClass}
            value={room}
            onChange={(e) => setRoom(e.target.value as (typeof CLASS_ROOMS)[number])}
            required
          >
            {CLASS_ROOMS.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </Field>
        <Field label="班別類型">
          <select className={inputClass} value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="regular">恆常／暑期</option>
            <option value="practice">操卷班</option>
          </select>
        </Field>
        <Field label="👥 名額">
          <input className={inputClass} type="number" min={1} value={capacity} onChange={(e) => setCapacity(e.target.value)} />
        </Field>
        <Field label="📅 開始日期">
          <input className={inputClass} type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </Field>
        <Field label="📅 結束日期">
          <input className={inputClass} type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
        </Field>
        <Field label="📌 班別狀態">
          <select className={inputClass} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="active">🟢 生效中</option>
            <option value="inactive">⏸️ 已停用</option>
          </select>
        </Field>
      </div>
      {error && <ErrorNote message={error} />}
      {success && <SuccessNote message={success} />}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" size="sm" loading={busy === "save"} disabled={busy !== null} icon={<Icon name="save" size={14} />}>
          💾 儲存班別
        </Button>
        <Button type="button" variant="danger" size="sm" loading={busy === "delete"} disabled={busy !== null} onClick={onDelete} icon={<Icon name="trash" size={14} />}>
          🗑️ 刪除班別
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          ✖️ 收埋
        </Button>
      </div>
    </form>
  );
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
  const [cMaxLeave, setCMaxLeave] = useState("");
  const [cTermName, setCTermName] = useState("");
  const [cDiscountType, setCDiscountType] = useState<DiscountType>("NONE");
  const [cDiscountValue, setCDiscountValue] = useState("");
  const [cAccount, setCAccount] = useState("4101");

  // ---- class form ----
  const [kCourseId, setKCourseId] = useState("");
  const [kName, setKName] = useState("");
  const [kCode, setKCode] = useState("");
  const [kTutorId, setKTutorId] = useState("");
  const [kRoom, setKRoom] = useState<(typeof CLASS_ROOMS)[number]>("Room 1");
  const [kKind, setKKind] = useState<"regular" | "practice">("regular");
  const [kCapacity, setKCapacity] = useState("");
  const [kStartDate, setKStartDate] = useState("");
  const [kEndDate, setKEndDate] = useState("");
  const [kSchedules, setKSchedules] = useState<ScheduleRow[]>([]);

  const [courseError, setCourseError] = useState<string | null>(null);
  const [courseSuccess, setCourseSuccess] = useState<string | null>(null);
  const [classError, setClassError] = useState<string | null>(null);
  const [classSuccess, setClassSuccess] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);

  const [editingCourseId, setEditingCourseId] = useState<string | null>(null);
  const [editingClassId, setEditingClassId] = useState<string | null>(null);
  const [scheduleClassId, setScheduleClassId] = useState<string | null>(null);

  const courses = (coursesQ.data?.courses ?? []) as unknown as CourseRow[];
  const classes = (classesQ.data?.classes ?? []) as unknown as ClassRow[];
  const tutors = (tutorsQ.data?.tutors ?? []) as unknown as TutorOption[];

  async function refreshAll() {
    await Promise.all([coursesQ.refetch(), classesQ.refetch()]);
  }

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
        maxLeavePerTerm: cMaxLeave.trim() ? Number(cMaxLeave) : null,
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
      setCMaxLeave("");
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
    if (!kRoom) {
      setClassError("請選擇課室（Room 1 / Room 2 / Room 3）");
      return;
    }
    try {
      const res = await createClassM.mutateAsync({
        courseId: kCourseId,
        name: kName.trim(),
        code: toNullable(kCode),
        tutorId: toNullable(kTutorId),
        room: kRoom,
        kind: kKind,
        capacity: kCapacity.trim() ? Number(kCapacity) : null,
        startDate: toNullable(kStartDate),
        endDate: toNullable(kEndDate),
        schedules: kSchedules,
      });
      setClassSuccess(`✅ 已新增班別 ${res.class.name}（${res.class.code}）`);
      setKName("");
      setKCode("");
      setKTutorId("");
      setKRoom("Room 1");
      setKKind("regular");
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

  async function downloadTimetable(classId?: string) {
    setPdfError(null);
    setPdfBusy(classId ?? "all");
    try {
      const res = await utils.client.education.timetable.pdf.query(
        classId ? { classId } : {},
      );
      downloadBase64Pdf(res.filename, res.pdfBase64);
    } catch (err) {
      setPdfError(friendlyError(err));
    } finally {
      setPdfBusy(null);
    }
  }

  const scheduleClass = classes.find((k) => k.id === scheduleClassId) ?? null;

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
          <Field label="📝 每期請假上限（留空＝不限）">
            <input
              className={inputClass}
              type="number"
              min={0}
              value={cMaxLeave}
              onChange={(e) => setCMaxLeave(e.target.value)}
              placeholder="例如：2"
              data-testid="course-create-max-leave"
            />
          </Field>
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
              loading={pdfBusy === "all"}
              disabled={pdfBusy !== null && pdfBusy !== "all"}
              onClick={() => downloadTimetable()}
              icon={<Icon name="calendar" size={14} />}
              data-testid="courses-download-timetable-pdf"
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
                  <th className={thClass}>狀態</th>
                  <th className={thClass}>收費計劃</th>
                  <th className={thClass}>學費</th>
                  <th className={thClass}>折扣</th>
                  <th className={thClass}>收入科目</th>
                  <th className={thClass}>班別</th>
                  <th className={thClass}>報讀</th>
                  <th className={thClass}>操作</th>
                </tr>
              </thead>
              <tbody>
                {courses.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="px-4 py-8 text-center text-slate-400">
                      仲未有課程，用上面表格新增第一個啦。
                    </td>
                  </tr>
                ) : (
                  courses.map((c) => (
                    <Fragment key={c.id}>
                      <tr className="border-b border-slate-100">
                        <td className="px-4 py-2 font-mono text-xs">{c.code}</td>
                        <td className="max-w-[240px] px-4 py-2">
                          <div className="font-medium text-slate-900">{c.name}</div>
                          {c.subject && <div className="text-xs text-slate-500">📖 {c.subject}</div>}
                          {c.description && <div className="text-xs text-slate-500">📝 {c.description}</div>}
                        </td>
                        <td className="px-4 py-2">
                          <StatusBadge label={activeStatusLabel(c.status)} className={activeStatusClass(c.status)} />
                        </td>
                        <td className="px-4 py-2 text-xs">
                          <div>{PLAN_LABEL[c.planType] ?? c.planType}</div>
                          {c.maxLeavePerTerm !== null && c.maxLeavePerTerm !== undefined && (
                            <div className="text-[11px] text-slate-500" data-testid="course-max-leave">
                              📝 請假上限 {c.maxLeavePerTerm} 次／期
                            </div>
                          )}
                        </td>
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
                        <td className="px-4 py-2">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setEditingCourseId(editingCourseId === c.id ? null : c.id)}
                            icon={<Icon name="pen" size={14} />}
                          >
                            ✏️ 編輯
                          </Button>
                        </td>
                      </tr>
                      {editingCourseId === c.id && (
                        <tr className="border-b border-slate-100">
                          <td colSpan={10} className="px-4 py-3">
                            <CourseEditRow course={c} onChanged={refreshAll} onClose={() => setEditingCourseId(null)} />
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
          <Field label="🚪 房間">
            <select
              className={inputClass}
              value={kRoom}
              onChange={(e) => setKRoom(e.target.value as (typeof CLASS_ROOMS)[number])}
              required
            >
              {CLASS_ROOMS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </Field>
          <Field label="班別類型">
            <select
              className={inputClass}
              value={kKind}
              onChange={(e) => setKKind(e.target.value as "regular" | "practice")}
            >
              <option value="regular">恆常／暑期</option>
              <option value="practice">操卷班</option>
            </select>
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
                  <th className={thClass}>狀態</th>
                  <th className={thClass}>房間</th>
                  <th className={thClass}>名額</th>
                  <th className={thClass}>時間表</th>
                  <th className={thClass}>日期</th>
                  <th className={thClass}>操作</th>
                </tr>
              </thead>
              <tbody>
                {classes.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="px-4 py-8 text-center text-slate-400">
                      仲未有班別，用上面表格新增第一個啦。
                    </td>
                  </tr>
                ) : (
                  classes.map((k) => (
                    <Fragment key={k.id}>
                      <tr className="border-b border-slate-100">
                        <td className="px-4 py-2 font-mono text-xs">{k.code}</td>
                        <td className="px-4 py-2 font-medium text-slate-900">
                          {classDisplayName({ courseName: k.course.name, tutorName: k.tutor?.name })}
                          {k.kind === "practice" ? " · 操卷班" : ""}
                        </td>
                        <td className="px-4 py-2 text-xs text-slate-600">
                          {k.course.code} · {k.course.name}
                        </td>
                        <td className="px-4 py-2 text-xs text-slate-600">{k.tutor?.name ?? "—"}</td>
                        <td className="px-4 py-2">
                          <StatusBadge label={activeStatusLabel(k.status)} className={activeStatusClass(k.status)} />
                        </td>
                        <td className="px-4 py-2 text-xs text-slate-600">{k.room ?? "—"}</td>
                        <td className="px-4 py-2 text-xs">{k.capacity ?? "—"}</td>
                        <td className="px-4 py-2 text-xs text-slate-600">{scheduleText(k.schedules)}</td>
                        <td className="px-4 py-2 text-xs text-slate-500">
                          {k.startDate ? formatDate(k.startDate) : "—"}
                          {k.endDate ? ` 至 ${formatDate(k.endDate)}` : ""}
                        </td>
                        <td className="px-4 py-2">
                          <div className="flex flex-wrap gap-1.5">
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => setEditingClassId(editingClassId === k.id ? null : k.id)}
                              icon={<Icon name="pen" size={14} />}
                            >
                              ✏️ 編輯
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => setScheduleClassId(scheduleClassId === k.id ? null : k.id)}
                              icon={<Icon name="calendar" size={14} />}
                            >
                              🗓️ 每週時間
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              loading={pdfBusy === k.id}
                              disabled={pdfBusy !== null && pdfBusy === "all"}
                              onClick={() => downloadTimetable(k.id)}
                              icon={<Icon name="download" size={14} />}
                              data-testid={`class-download-pdf-${k.code}`}
                            >
                              📅 班別月曆 PDF
                            </Button>
                          </div>
                        </td>
                      </tr>
                      {editingClassId === k.id && (
                        <tr className="border-b border-slate-100">
                          <td colSpan={10} className="px-4 py-3">
                            <ClassEditRow
                              cls={k}
                              tutors={tutors}
                              onChanged={refreshAll}
                              onClose={() => setEditingClassId(null)}
                            />
                          </td>
                        </tr>
                      )}
                      {scheduleClassId === k.id && (
                        <tr className="border-b border-slate-100">
                          <td colSpan={10} className="px-4 py-3">
                            <WeeklyScheduleEditor
                              key={k.id}
                              cls={k}
                              onChanged={async () => {
                                await utils.education.class.list.invalidate();
                                await classesQ.refetch();
                              }}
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
      {scheduleClass && (
        <p className="text-xs text-slate-400">
          💡 只想改某一日？去月曆撳嗰日嘅課堂，改動只影響嗰一日，其他星期唔變。
        </p>
      )}
    </div>
  );
}
