"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { trpc } from "@/lib/trpc/client";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/icons";
import { friendlyError } from "@/lib/display";
import {
  classDisplayName,
  classKindLabel,
  resolveRoom,
  seasonLabel,
} from "@/lib/class-timetable";
import {
  ErrorNote,
  WEEKDAY_LABEL,
  downloadBase64Pdf,
} from "@/components/education/shared";
import { WeeklyScheduleList } from "@/components/education/weekly-schedule-list";

/** 每週欄位次序：星期一 → 星期日（對應 JS Date.getDay() 0=日） */
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

/** 拖拉門檻：郁超過 5px 先當拖動，唔夠就當撳一下 */
const DRAG_THRESHOLD_PX = 5;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function shortDateLabel(date: Date): string {
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

type ScheduleItem = { id: string; weekday: number; startTime: string; endTime: string; room?: string | null };

type LessonClass = {
  id: string;
  name: string;
  code: string;
  room: string | null;
  kind?: string | null;
  capacity: number | null;
  course: { id: string; name: string; code: string };
  tutor: {
    id: string;
    name: string;
    tutorNo: string;
    speciality: string | null;
    phone: string | null;
  } | null;
  schedules: ScheduleItem[];
  status?: string | null;
  startDate?: string | Date | null;
  endDate?: string | Date | null;
  _count: { enrollments: number };
};

type ScheduleExceptionItem = {
  id: string;
  scheduleId: string;
  originalDate: string | Date;
  newDate: string | Date | null;
  newStartTime: string | null;
  newEndTime: string | null;
  note: string | null;
};

type ExtraSessionItem = {
  id: string;
  classId: string;
  date: string | Date;
  startTime: string;
  endTime: string;
  note: string | null;
};

/** 月曆上一節堂：循環堂（某日）／循環堂例外（搬咗／改時間）／單日落堂 */
type OccurrenceKind = "schedule" | "exception" | "extra";

type Occurrence = {
  /** 該格內唯一：schedule:<scheduleId>:<date> / exception:<id> / extra:<id> */
  key: string;
  kind: OccurrenceKind;
  /** scheduleId（schedule/exception）或 extraId（extra） */
  id: string;
  scheduleId: string | null;
  /** schedule：原本嗰日（= dateKey）；exception：例外嘅 originalDate */
  originalDateKey: string | null;
  /** 而家出現喺邊日 */
  dateKey: string;
  weekday: number;
  startTime: string;
  endTime: string;
  note: string | null;
  cls: LessonClass;
};

type DragState = {
  pointerId: number;
  occ: Occurrence;
  startX: number;
  startY: number;
  moved: boolean;
  targetDateKey: string | null;
};

type PanelState =
  | {
      mode: "edit";
      occ: Occurrence;
      date: Date;
      startTime: string;
      endTime: string;
      note: string;
      topic: string;
    }
  | {
      mode: "create";
      date: Date;
      classId: string;
      startTime: string;
      endTime: string;
      note: string;
    };

type ClipboardLesson = {
  classId: string;
  courseName: string;
  className: string;
  tutorName: string;
  startTime: string;
  endTime: string;
};

type Notice = { kind: "busy" | "ok" | "error"; text: string };

type TutorStyle = { chip: string; accent: string };

const TUTOR_STYLES: TutorStyle[] = [
  { chip: "border-sky-200 bg-sky-50 text-sky-800", accent: "border-l-sky-400" },
  { chip: "border-emerald-200 bg-emerald-50 text-emerald-800", accent: "border-l-emerald-400" },
  { chip: "border-amber-200 bg-amber-50 text-amber-800", accent: "border-l-amber-400" },
  { chip: "border-violet-200 bg-violet-50 text-violet-800", accent: "border-l-violet-400" },
  { chip: "border-rose-200 bg-rose-50 text-rose-800", accent: "border-l-rose-400" },
  { chip: "border-teal-200 bg-teal-50 text-teal-800", accent: "border-l-teal-400" },
  { chip: "border-orange-200 bg-orange-50 text-orange-800", accent: "border-l-orange-400" },
  { chip: "border-indigo-200 bg-indigo-50 text-indigo-800", accent: "border-l-indigo-400" },
];

const NO_TUTOR_STYLE: TutorStyle = {
  chip: "border-dashed border-slate-300 bg-slate-50 text-slate-400",
  accent: "border-l-slate-300",
};

function hashString(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function tutorStyle(tutor: { id: string; name: string } | null): TutorStyle {
  if (!tutor) return NO_TUTOR_STYLE;
  const key = tutor.id || tutor.name;
  return TUTOR_STYLES[hashString(key) % TUTOR_STYLES.length];
}

/** 固定用同一位導師同一個 emoji（👩‍🏫 / 🧑‍🏫） */
function tutorEmoji(tutor: { id: string; name: string } | null): string {
  if (!tutor) return "❓";
  return hashString(tutor.id || tutor.name) % 2 === 0 ? "👩‍🏫" : "🧑‍🏫";
}

function weekdayName(weekday: number): string {
  return WEEKDAY_LABEL[weekday] ?? `星期${weekday}`;
}

function slotLabel(s: { startTime: string; endTime: string }): string {
  return `${s.startTime}–${s.endTime}`;
}

/** 開始時間 + 1 小時（HH:MM；超過 23:59 夾去 23:59，冇效時間回傳 null） */
function plusOneHour(hhmm: string): string | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm ?? "");
  if (!m) return null;
  const total = Math.min(Number(m[1]) * 60 + Number(m[2]) + 60, 23 * 60 + 59);
  const hh = String(Math.floor(total / 60)).padStart(2, "0");
  const mm = String(total % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function addDays(d: Date, days: number): Date {
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  next.setDate(next.getDate() + days);
  return next;
}

/** 搵最近嘅指定星期幾（同一星期內，距離 >3 日就向後／前搵最接近嗰日） */
function nearestDateWithWeekday(base: Date, weekday: number): Date {
  const day = startOfDay(base);
  let delta = (weekday - day.getDay() + 7) % 7;
  if (delta > 3) delta -= 7;
  return addDays(day, delta);
}

function dateKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseDateKey(key: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

function dateLabel(d: Date): string {
  return `${dateKey(d)} ${weekdayName(d.getDay())}`;
}

function monthLabel(d: Date): string {
  return `${d.getFullYear()}年${d.getMonth() + 1}月`;
}

/** @db.Date（UTC 午夜）或 ISO 字串 → YYYY-MM-DD */
function toDateOnlyKey(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  if (typeof value === "string") return value.slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
}

function isClassActive(cls: LessonClass): boolean {
  if (cls.status == null) return true;
  return cls.status.toLowerCase() === "active";
}

/** 循環班別喺某日有冇效：生效中 + 日期喺 startDate～endDate 之內 */
function classRunsOnDate(cls: LessonClass, date: Date): boolean {
  if (!isClassActive(cls)) return false;
  const key = dateKey(date);
  const start = toDateOnlyKey(cls.startDate);
  const end = toDateOnlyKey(cls.endDate);
  if (start && key < start) return false;
  if (end && key > end) return false;
  return true;
}

function byStartTime(a: Occurrence, b: Occurrence): number {
  return (
    a.startTime.localeCompare(b.startTime) ||
    a.endTime.localeCompare(b.endTime) ||
    a.cls.course.name.localeCompare(b.cls.course.name, "zh-HK") ||
    a.cls.name.localeCompare(b.cls.name, "zh-HK")
  );
}

export function TimetableView() {
  const utils = trpc.useUtils();
  const classesQ = trpc.education.class.list.useQuery({});
  const tutorsQ = trpc.education.tutor.list.useQuery();
  const [monthCursor, setMonthCursor] = useState<Date>(
    () => new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  );
  const monthKey = `${monthCursor.getFullYear()}-${String(monthCursor.getMonth() + 1).padStart(2, "0")}`;
  const lessonsQ = trpc.education.lesson.list.useQuery({ month: monthKey });
  const upsertTopicMut = trpc.education.lesson.upsertTopic.useMutation();
  const upsertExceptionMut = trpc.education.calendar.exception.upsert.useMutation();
  const updateExceptionMut = trpc.education.calendar.exception.update.useMutation();
  const removeExceptionMut = trpc.education.calendar.exception.remove.useMutation();
  const createExtraMut = trpc.education.calendar.extra.create.useMutation();
  const updateExtraMut = trpc.education.calendar.extra.update.useMutation();
  const deleteExtraMut = trpc.education.calendar.extra.delete.useMutation();

  const [today] = useState<Date>(() => startOfDay(new Date()));
  const [selectedDate, setSelectedDate] = useState<Date>(() => startOfDay(new Date()));
  const [refreshing, setRefreshing] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  // 月曆：每個日期嘅堂獨立（拖日／改時間／複製貼上／新增刪除）
  const [panel, setPanel] = useState<PanelState | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [pasting, setPasting] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [clipboard, setClipboard] = useState<ClipboardLesson | null>(null);
  const [ghost, setGhost] = useState<{ x: number; y: number; occ: Occurrence } | null>(null);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [dropDateKey, setDropDateKey] = useState<string | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const abortDragRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef<boolean>(false);

  // 離開頁面時一定要收乾淨拖拉 listener
  useEffect(
    () => () => {
      abortDragRef.current?.();
    },
    [],
  );

  const classes: LessonClass[] = useMemo(
    () => classesQ.data?.classes ?? [],
    [classesQ.data],
  );
  const exceptions: ScheduleExceptionItem[] = useMemo(
    () => classesQ.data?.exceptions ?? [],
    [classesQ.data],
  );
  const extraSessions: ExtraSessionItem[] = useMemo(
    () => classesQ.data?.extraSessions ?? [],
    [classesQ.data],
  );

  const activeClasses = useMemo(() => classes.filter(isClassActive), [classes]);

  // 月曆格仔：星期一 → 星期日，補齊頭尾空白格
  const monthCells = useMemo(() => {
    const year = monthCursor.getFullYear();
    const month = monthCursor.getMonth();
    const leading = (new Date(year, month, 1).getDay() + 6) % 7;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: { key: string; date: Date | null }[] = [];
    for (let i = 0; i < leading; i += 1) cells.push({ key: `lead-${i}`, date: null });
    for (let day = 1; day <= daysInMonth; day += 1) {
      const date = new Date(year, month, day);
      cells.push({ key: dateKey(date), date });
    }
    let trail = 0;
    while (cells.length % 7 !== 0) {
      cells.push({ key: `trail-${trail}`, date: null });
      trail += 1;
    }
    return cells;
  }, [monthCursor]);

  // 投影：循環堂（扣走有例外嘅日子）＋ 例外堂（搬入／改時間）＋ 單日落堂
  const monthProjection = useMemo(() => {
    const map = new Map<string, Occurrence[]>();
    const classIndex = new Map<string, LessonClass>();
    for (const cls of classes) classIndex.set(cls.id, cls);
    const scheduleIndex = new Map<string, { schedule: ScheduleItem; cls: LessonClass }>();
    for (const cls of classes) {
      for (const s of cls.schedules) scheduleIndex.set(s.id, { schedule: s, cls });
    }
    const exceptionIndex = new Map<string, ScheduleExceptionItem>();
    for (const ex of exceptions) {
      const origKey = toDateOnlyKey(ex.originalDate);
      if (origKey) exceptionIndex.set(`${ex.scheduleId}|${origKey}`, ex);
    }

    const add = (occ: Occurrence) => {
      const list = map.get(occ.dateKey);
      if (list) list.push(occ);
      else map.set(occ.dateKey, [occ]);
    };

    for (const cell of monthCells) {
      if (!cell.date) continue;
      const date = cell.date;
      const key = cell.key;
      const weekday = date.getDay();

      // 1) 循環堂（冇例外嘅日子）
      for (const cls of classes) {
        if (!classRunsOnDate(cls, date)) continue;
        for (const s of cls.schedules) {
          if (s.weekday !== weekday) continue;
          if (exceptionIndex.has(`${s.id}|${key}`)) continue;
          add({
            key: `schedule:${s.id}:${key}`,
            kind: "schedule",
            id: s.id,
            scheduleId: s.id,
            originalDateKey: key,
            dateKey: key,
            weekday,
            startTime: s.startTime,
            endTime: s.endTime,
            note: null,
            cls,
          });
        }
      }

      // 2) 例外堂（搬咗嚟呢日／呢日改咗時間）
      for (const ex of exceptions) {
        if (!ex.newDate) continue;
        if (toDateOnlyKey(ex.newDate) !== key) continue;
        const info = scheduleIndex.get(ex.scheduleId);
        if (!info) continue;
        add({
          key: `exception:${ex.id}`,
          kind: "exception",
          id: ex.id,
          scheduleId: ex.scheduleId,
          originalDateKey: toDateOnlyKey(ex.originalDate),
          dateKey: key,
          weekday,
          startTime: ex.newStartTime ?? info.schedule.startTime,
          endTime: ex.newEndTime ?? info.schedule.endTime,
          note: ex.note ?? null,
          cls: info.cls,
        });
      }

      // 3) 單日落堂
      for (const extra of extraSessions) {
        if (toDateOnlyKey(extra.date) !== key) continue;
        const cls = classIndex.get(extra.classId);
        if (!cls) continue;
        add({
          key: `extra:${extra.id}`,
          kind: "extra",
          id: extra.id,
          scheduleId: null,
          originalDateKey: null,
          dateKey: key,
          weekday,
          startTime: extra.startTime,
          endTime: extra.endTime,
          note: extra.note ?? null,
          cls,
        });
      }
    }

    let total = 0;
    for (const list of map.values()) {
      list.sort(byStartTime);
      total += list.length;
    }
    return { map, total, daysWithLessons: map.size };
  }, [monthCells, classes, exceptions, extraSessions]);

  const monthTutors = useMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number }>();
    for (const list of monthProjection.map.values()) {
      for (const occ of list) {
        const t = occ.cls.tutor;
        if (!t) continue;
        const existing = map.get(t.id);
        if (existing) existing.count += 1;
        else map.set(t.id, { id: t.id, name: t.name, count: 1 });
      }
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, "zh-HK"));
  }, [monthProjection]);

  const todayKey = dateKey(today);
  const selectedKey = dateKey(selectedDate);
  const panelClass = panel
    ? panel.mode === "edit"
      ? panel.occ.cls
      : classes.find((c) => c.id === panel.classId) ?? null
    : null;

  const loading = classesQ.isLoading || tutorsQ.isLoading;
  const queryError = classesQ.error ?? tutorsQ.error;
  const lessonIndex = useMemo(() => {
    const map = new Map<string, { lessonNo: number; topic: string | null }>();
    for (const row of lessonsQ.data?.lessons ?? []) {
      map.set(`${row.classId}|${row.date}`, { lessonNo: row.lessonNo, topic: row.topic });
    }
    return map;
  }, [lessonsQ.data]);

  async function downloadTimetablePdf() {
    setPdfError(null);
    setPdfBusy(true);
    try {
      const month = `${monthCursor.getFullYear()}-${String(monthCursor.getMonth() + 1).padStart(2, "0")}`;
      const res = await utils.client.education.timetable.pdf.query({ month });
      downloadBase64Pdf(res.filename, res.pdfBase64);
    } catch (err) {
      setPdfError(friendlyError(err));
    } finally {
      setPdfBusy(false);
    }
  }

  function goToToday() {
    setSelectedDate(today);
    setMonthCursor(new Date(today.getFullYear(), today.getMonth(), 1));
  }

  function shiftMonth(delta: number) {
    setMonthCursor((cur) => new Date(cur.getFullYear(), cur.getMonth() + delta, 1));
  }

  async function refreshClassList() {
    await utils.education.class.list.invalidate();
  }

  async function refreshTimetable() {
    setRefreshing(true);
    try {
      await Promise.all([
        utils.education.class.list.invalidate(),
        utils.education.tutor.list.invalidate(),
        utils.education.lesson.list.invalidate(),
      ]);
      await Promise.all([classesQ.refetch(), tutorsQ.refetch(), lessonsQ.refetch()]);
    } finally {
      setRefreshing(false);
    }
  }

  // ---------- 面板（手動設定時間／新增單日落堂） ----------

  function openEditPanel(occ: Occurrence) {
    setPanelError(null);
    setPanel({
      mode: "edit",
      occ,
      date: parseDateKey(occ.dateKey) ?? new Date(),
      startTime: occ.startTime,
      endTime: occ.endTime,
      note: occ.note ?? "",
      topic: lessonIndex.get(`${occ.cls.id}|${occ.dateKey}`)?.topic ?? "",
    });
  }

  function openCreatePanel(date: Date) {
    if (activeClasses.length === 0) {
      setNotice({
        kind: "error",
        text: "⚠️ 未有生效中嘅班別，請先去「課程同班別」新增班別",
      });
      return;
    }
    setPanelError(null);
    setPanel({
      mode: "create",
      date: startOfDay(date),
      classId: activeClasses[0].id,
      startTime: "16:00",
      endTime: "17:00",
      note: "",
    });
  }

  function closePanel() {
    setPanel(null);
    setPanelError(null);
  }

  async function handlePanelSave() {
    if (!panel || saving) return;
    setPanelError(null);
    const { startTime, endTime } = panel;
    if (!TIME_RE.test(startTime) || !TIME_RE.test(endTime)) {
      setPanelError("開始同結束時間都要填寫（HH:MM）");
      return;
    }
    if (endTime <= startTime) {
      setPanelError("結束時間必須遲過開始時間");
      return;
    }
    if (panel.mode === "create" && !panel.classId) {
      setPanelError("請選擇班別");
      return;
    }
    const targetDate = startOfDay(panel.date);
    const targetKey = dateKey(targetDate);
    const targetWeekday = targetDate.getDay();
    const note = panel.note.trim() ? panel.note.trim() : null;
    setSaving(true);
    setNotice({ kind: "busy", text: "⏳ 儲存中…" });
    try {
      if (panel.mode === "edit") {
        const occ = panel.occ;
        if (occ.kind === "schedule") {
          await upsertExceptionMut.mutateAsync({
            scheduleId: occ.id,
            originalDate: occ.originalDateKey ?? occ.dateKey,
            newDate: targetKey,
            newStartTime: startTime,
            newEndTime: endTime,
            note,
          });
        } else if (occ.kind === "exception") {
          await updateExceptionMut.mutateAsync({
            id: occ.id,
            newDate: targetKey,
            newStartTime: startTime,
            newEndTime: endTime,
            note,
          });
        } else {
          await updateExtraMut.mutateAsync({
            id: occ.id,
            date: targetKey,
            startTime,
            endTime,
            note,
          });
        }
        await upsertTopicMut.mutateAsync({
          classId: panel.occ.cls.id,
          date: targetKey,
          topic: panel.topic.trim() ? panel.topic.trim() : null,
        });
        await refreshClassList();
        await utils.education.lesson.list.invalidate();
        setNotice({
          kind: "ok",
          text: `✅ 已更新：${weekdayName(targetWeekday)} ${startTime}–${endTime}`,
        });
      } else {
        await createExtraMut.mutateAsync({
          classId: panel.classId,
          date: targetKey,
          startTime,
          endTime,
          note,
        });
        await refreshClassList();
        setNotice({
          kind: "ok",
          text: `➕ 已新增：${weekdayName(targetWeekday)} ${startTime}–${endTime}`,
        });
      }
      setPanel(null);
    } catch (err) {
      const msg = friendlyError(err);
      setPanelError(msg);
      setNotice({ kind: "error", text: `⚠️ ${msg}` });
    } finally {
      setSaving(false);
    }
  }

  async function handlePanelDelete() {
    if (!panel || panel.mode !== "edit" || saving) return;
    const occ = panel.occ;
    const confirmText = `${occ.cls.course.name}／${occ.cls.name}（${weekdayName(occ.weekday)} ${occ.startTime}–${occ.endTime}，只影響 ${occ.dateKey} 呢一日）`;
    if (!window.confirm(`確定刪除 ${confirmText}？`)) return;
    setSaving(true);
    setPanelError(null);
    setNotice({ kind: "busy", text: "⏳ 儲存中…" });
    try {
      if (occ.kind === "schedule") {
        await upsertExceptionMut.mutateAsync({
          scheduleId: occ.id,
          originalDate: occ.originalDateKey ?? occ.dateKey,
          newDate: null,
        });
      } else if (occ.kind === "exception") {
        await removeExceptionMut.mutateAsync({ id: occ.id });
      } else {
        await deleteExtraMut.mutateAsync({ id: occ.id });
      }
      await refreshClassList();
      setNotice({
        kind: "ok",
        text: `🗑️ 已刪除：${weekdayName(occ.weekday)} ${occ.startTime}–${occ.endTime}`,
      });
      setPanel(null);
    } catch (err) {
      const msg = friendlyError(err);
      setPanelError(msg);
      setNotice({ kind: "error", text: `⚠️ ${msg}` });
    } finally {
      setSaving(false);
    }
  }

  function handlePanelCopy() {
    if (!panel || panel.mode !== "edit") return;
    const occ = panel.occ;
    setClipboard({
      classId: occ.cls.id,
      courseName: occ.cls.course.name,
      className: occ.cls.name,
      tutorName: occ.cls.tutor?.name ?? "未安排導師",
      startTime: panel.startTime,
      endTime: panel.endTime,
    });
    setPanel(null);
    setPanelError(null);
  }

  // ---------- 複製／貼上（單日落堂） ----------

  async function pasteClipboard(targetDate: Date) {
    if (!clipboard || pasting) return;
    const copy = clipboard;
    const targetKey = dateKey(targetDate);
    setPasting(true);
    setNotice({ kind: "busy", text: "⏳ 貼上中…" });
    try {
      await createExtraMut.mutateAsync({
        classId: copy.classId,
        date: targetKey,
        startTime: copy.startTime,
        endTime: copy.endTime,
      });
      await refreshClassList();
      setNotice({
        kind: "ok",
        text: `📌 已貼上：${weekdayName(targetDate.getDay())} ${copy.startTime}–${copy.endTime}`,
      });
    } catch (err) {
      setNotice({ kind: "error", text: `⚠️ ${friendlyError(err)}` });
    } finally {
      setPasting(false);
    }
  }

  // ---------- 拖去另一日（只影響嗰一日；Pointer Events：滑鼠＋觸控） ----------

  async function moveOccurrence(occ: Occurrence, targetDate: Date) {
    const targetKey = dateKey(targetDate);
    setNotice({ kind: "busy", text: "⏳ 儲存中…" });
    try {
      if (occ.kind === "schedule") {
        await upsertExceptionMut.mutateAsync({
          scheduleId: occ.id,
          originalDate: occ.originalDateKey ?? occ.dateKey,
          newDate: targetKey,
          newStartTime: occ.startTime,
          newEndTime: occ.endTime,
          note: occ.note,
        });
      } else if (occ.kind === "exception") {
        await updateExceptionMut.mutateAsync({
          id: occ.id,
          newDate: targetKey,
          newStartTime: occ.startTime,
          newEndTime: occ.endTime,
          note: occ.note,
        });
      } else {
        await updateExtraMut.mutateAsync({
          id: occ.id,
          date: targetKey,
          startTime: occ.startTime,
          endTime: occ.endTime,
          note: occ.note,
        });
      }
      await refreshClassList();
      setNotice({
        kind: "ok",
        text: `✅ 已搬：${occ.cls.course.name} ${occ.cls.name}（${slotLabel(occ)}）→ ${weekdayName(targetDate.getDay())}`,
      });
    } catch (err) {
      setNotice({ kind: "error", text: `⚠️ ${friendlyError(err)}` });
      await refreshClassList().catch(() => undefined);
    }
  }

  function beginDrag(e: ReactPointerEvent<HTMLDivElement>, occ: Occurrence) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    // 先收乾淨任何殘留嘅拖拉
    abortDragRef.current?.();

    const chipEl = e.currentTarget;
    try {
      chipEl.setPointerCapture(e.pointerId);
    } catch {
      // 唔支援 pointer capture 都照用 window listener
    }

    const state: DragState = {
      pointerId: e.pointerId,
      occ,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      targetDateKey: null,
    };
    dragRef.current = state;

    function cleanup() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("keydown", onKeyDown);
      if (abortDragRef.current === abort) abortDragRef.current = null;
    }

    function teardown() {
      dragRef.current = null;
      cleanup();
      try {
        if (chipEl.hasPointerCapture(state.pointerId)) {
          chipEl.releasePointerCapture(state.pointerId);
        }
      } catch {
        // 忽略
      }
      setGhost(null);
      setDraggingKey(null);
      setDropDateKey(null);
    }

    function finish(ev: PointerEvent | null, cancelled: boolean) {
      if (ev && ev.pointerId !== state.pointerId) return;
      if (dragRef.current !== state) return;
      teardown();
      if (cancelled) return;
      if (!state.moved) {
        // 冇拖拉 → 當撳一下，開手動設定面板
        openEditPanel(state.occ);
        return;
      }
      // 拖完之後嘅 click 唔好當成撳格仔
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 300);
      const key = state.targetDateKey;
      if (!key) return; // 放咗喺月曆外面 → 乜都唔改
      if (key === state.occ.dateKey) return; // 放返原本嗰格 → 冇變
      const targetDate = parseDateKey(key);
      if (!targetDate) return;
      void moveOccurrence(state.occ, targetDate);
    }

    function onMove(ev: PointerEvent) {
      if (ev.pointerId !== state.pointerId) return;
      if (!state.moved) {
        const dx = ev.clientX - state.startX;
        const dy = ev.clientY - state.startY;
        if (Math.hypot(dx, dy) <= DRAG_THRESHOLD_PX) return;
        state.moved = true;
        setDraggingKey(state.occ.key);
        setNotice(null);
      }
      ev.preventDefault();
      setGhost({ x: ev.clientX, y: ev.clientY, occ: state.occ });
      const el = document.elementFromPoint(ev.clientX, ev.clientY);
      const cell = el instanceof Element ? el.closest<HTMLElement>("[data-date]") : null;
      const key = cell?.getAttribute("data-date") ?? null;
      state.targetDateKey = key;
      setDropDateKey(key);
    }

    function onUp(ev: PointerEvent) {
      finish(ev, false);
    }

    function onCancel(ev: PointerEvent) {
      finish(ev, true);
    }

    function onBlur() {
      finish(null, true);
    }

    function onKeyDown(ev: KeyboardEvent) {
      if (ev.key === "Escape") finish(null, true);
    }

    function abort() {
      if (dragRef.current === state) teardown();
    }

    abortDragRef.current = abort;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onBlur);
    window.addEventListener("keydown", onKeyDown);
  }

  // ---------- 格仔操作（貼上／新增） ----------

  function activateCell(date: Date) {
    setSelectedDate(startOfDay(date));
    if (clipboard) {
      setPanel(null);
      setPanelError(null);
      void pasteClipboard(date);
      return;
    }
    openCreatePanel(date);
  }

  function handleCellClick(e: ReactMouseEvent<HTMLDivElement>, date: Date) {
    if (suppressClickRef.current) return;
    const target = e.target;
    if (target instanceof Element && target.closest("[data-schedule-id]")) return;
    activateCell(date);
  }

  function handleCellKeyDown(e: ReactKeyboardEvent<HTMLDivElement>, date: Date) {
    if (e.target !== e.currentTarget) return;
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    activateCell(date);
  }

  function handleChipKeyDown(e: ReactKeyboardEvent<HTMLDivElement>, occ: Occurrence) {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    e.stopPropagation();
    openEditPanel(occ);
  }

  return (
    <div className="space-y-4">
      {/* 摘要 + 導師顏色圖例 + PDF */}
      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-slate-700">
            📊 本月共 {monthProjection.total} 堂・🧑‍🏫 {monthTutors.length} 位導師
          </span>
          <span
            data-testid="season-label"
            className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800"
          >
            {seasonLabel(monthCursor.getMonth() + 1)}
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Link
              href="/dashboard/courses"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
            >
              ➕ 去課程同班別新增班別
            </Link>
            <Button
              variant="secondary"
              size="sm"
              loading={pdfBusy}
              onClick={downloadTimetablePdf}
              icon={<Icon name="download" size={14} />}
              data-testid="timetable-download-month-pdf"
            >
              📄 下載時間表 PDF
            </Button>
          </div>
        </div>
        {pdfError && <ErrorNote message={pdfError} />}
        {monthTutors.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-slate-500">🎨 導師顏色：</span>
            {monthTutors.map((t) => {
              const style = tutorStyle(t);
              return (
                <span
                  key={t.id}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium ${style.chip}`}
                >
                  {tutorEmoji(t)} {t.name}
                  <span className="opacity-70">（{t.count} 堂）</span>
                </span>
              );
            })}
          </div>
        )}
      </div>

      {loading && <p className="text-sm text-slate-500">⏳ 載入中…</p>}
      {queryError && <ErrorNote message={friendlyError(queryError)} />}

      {!loading && !queryError && classes.length === 0 && (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
          <p>📭 仲未有班別時間表，未知道每日邊個時段有堂。</p>
          <p className="mt-2">
            <Link
              href="/dashboard/courses"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
            >
              ➕ 去課程同班別新增班別
            </Link>
          </p>
        </div>
      )}

      {!loading && !queryError && classes.length > 0 && (
        <>
          <WeeklyScheduleList
            classes={classes}
            tutors={(tutorsQ.data?.tutors ?? []).map((t) => ({ id: t.id, name: t.name, tutorNo: t.tutorNo }))}
            onChanged={refreshTimetable}
          />
          {/* 每月月曆：唯一工作區（每格每節堂獨立：拖拉搬日／改時間／複製貼上／新增刪除） */}
          <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
            {clipboard && (
              <div
                data-testid="clipboard-banner"
                className="sticky top-2 z-40 flex flex-wrap items-center gap-2 rounded-xl border border-blue-300 bg-blue-50 px-3 py-2 text-xs font-medium text-blue-800 shadow-sm"
              >
                <span>
                  📋 已複製：{clipboard.courseName} {clipboard.startTime}–{clipboard.endTime}（
                  {clipboard.className}）— 撳另一日格仔貼上
                </span>
                <button
                  type="button"
                  data-testid="clipboard-cancel"
                  onClick={() => setClipboard(null)}
                  className="ml-auto rounded-lg border border-blue-300 bg-white px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100"
                >
                  ✖️ 取消複製
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-semibold text-slate-900">🗓️ 每月月曆</h2>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => shiftMonth(-1)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
                >
                  ◀️ 上個月
                </button>
                <span className="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 font-mono text-sm font-semibold text-blue-700">
                  📅 {monthLabel(monthCursor)}
                </span>
                <button
                  type="button"
                  onClick={() => shiftMonth(1)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
                >
                  下個月 ▶️
                </button>
                <button
                  type="button"
                  onClick={goToToday}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
                >
                  📍 今日
                </button>
              </div>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <span className="text-xs text-slate-600">
                  📊 本月共 {monthProjection.total} 堂・📅 {monthProjection.daysWithLessons} 日有堂
                </span>
                <button
                  type="button"
                  onClick={refreshTimetable}
                  disabled={refreshing}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  🔄 {refreshing ? "更新中…" : "重新整理"}
                </button>
              </div>
            </div>

            <p className="text-xs text-slate-500">
              🖱️ 每格每節堂獨立：拖去另一日只搬嗰日・撳課堂改時間／複製・撳空白位新增
            </p>

            {notice && (
              <div
                role="status"
                data-testid="timetable-notice"
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                  notice.kind === "error"
                    ? "border-amber-300 bg-amber-50 text-amber-800"
                    : notice.kind === "busy"
                      ? "border-slate-200 bg-slate-50 text-slate-600"
                      : "border-emerald-300 bg-emerald-50 text-emerald-800"
                }`}
              >
                {notice.text}
              </div>
            )}

            <div className="overflow-x-auto">
              <div className="min-w-[900px]" data-testid="month-calendar">
                <div className="grid grid-cols-7 gap-1">
                  {WEEK_ORDER.map((weekday) => (
                    <div
                      key={weekday}
                      className={`rounded-t-lg border px-2 py-1.5 text-center text-xs font-medium ${
                        weekday === 0 || weekday === 6
                          ? "border-slate-200 bg-slate-100 text-slate-500"
                          : "border-slate-200 bg-slate-50 text-slate-600"
                      }`}
                    >
                      📅 {weekdayName(weekday)}
                    </div>
                  ))}
                </div>
                <div className="mt-1 grid grid-cols-7 gap-1">
                  {monthCells.map((cell) => {
                    if (!cell.date) {
                      return (
                        <div
                          key={cell.key}
                          aria-hidden="true"
                          className="min-h-[112px] rounded-lg border border-dashed border-slate-100 bg-slate-50/40"
                        />
                      );
                    }
                    const date = cell.date;
                    const dayKey = cell.key;
                    const isToday = dayKey === todayKey;
                    const isSelected = dayKey === selectedKey;
                    const isWeekend = date.getDay() === 0 || date.getDay() === 6;
                    const isDropTarget = dropDateKey === dayKey;
                    const cellOccs = monthProjection.map.get(dayKey) ?? [];
                    return (
                      <div
                        key={dayKey}
                        role="button"
                        tabIndex={0}
                        data-testid="month-cell"
                        data-date={dayKey}
                        data-weekday={date.getDay()}
                        data-drop-target={isDropTarget ? "true" : undefined}
                        aria-pressed={isSelected}
                        onClick={(e) => handleCellClick(e, date)}
                        onKeyDown={(e) => handleCellKeyDown(e, date)}
                        title={`${dateLabel(date)}（${cellOccs.length} 堂）`}
                        className={`flex min-h-[112px] flex-col gap-1 rounded-lg border p-1.5 text-left align-top transition-colors ${
                          isDropTarget
                            ? "border-amber-500 bg-amber-50 ring-2 ring-amber-300"
                            : isSelected
                              ? "border-blue-500 bg-blue-50/70 ring-2 ring-blue-300"
                              : isToday
                                ? "border-blue-400 bg-blue-50 hover:bg-blue-50/70"
                                : isWeekend
                                  ? "border-slate-200 bg-slate-50/70 hover:bg-slate-100"
                                  : "border-slate-200 bg-white hover:bg-slate-50"
                        } ${clipboard ? "cursor-copy" : "cursor-pointer"}`}
                      >
                        <div className="flex items-center gap-1">
                          <span
                            className={`text-sm font-semibold ${
                              isToday
                                ? "text-blue-700"
                                : isWeekend
                                  ? "text-slate-500"
                                  : "text-slate-800"
                            }`}
                          >
                            {date.getDate()}
                          </span>
                          {isToday && (
                            <span className="rounded-full bg-blue-600 px-1.5 py-0.5 text-[10px] text-white">
                              今日
                            </span>
                          )}
                          <span className="ml-auto flex items-center gap-1">
                            {clipboard && (
                              <span
                                className="text-[10px] text-blue-500"
                                title="撳呢格貼上"
                              >
                                📌
                              </span>
                            )}
                            {cellOccs.length > 0 && (
                              <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                                {cellOccs.length} 堂
                              </span>
                            )}
                          </span>
                        </div>
                        {cellOccs.length === 0 ? (
                          <span className="text-[11px] text-slate-300">—</span>
                        ) : (
                          <div
                            data-testid="day-lessons"
                            data-scrollable={cellOccs.length > 2 ? "true" : undefined}
                            onWheel={(e) => e.stopPropagation()}
                            className={`space-y-1 ${
                              cellOccs.length > 2
                                ? "max-h-[142px] overflow-y-auto overscroll-contain pr-0.5 [scrollbar-width:thin]"
                                : ""
                            }`}
                          >
                            {cellOccs.map((occ) => {
                              const style = tutorStyle(occ.cls.tutor);
                              const tutorName = occ.cls.tutor?.name ?? "未安排導師";
                              const displayName = classDisplayName({
                                courseName: occ.cls.course.name,
                                tutorName: occ.cls.tutor?.name,
                              });
                              const lesson = lessonIndex.get(`${occ.cls.id}|${occ.dateKey}`);
                              const room = resolveRoom(
                                occ.cls.schedules.find((s) => s.id === occ.scheduleId)?.room,
                                occ.cls.room,
                              );
                              const isDragging = draggingKey === occ.key;
                              const kindBadge =
                                occ.kind === "extra"
                                  ? "📌 單日"
                                  : occ.kind === "exception"
                                    ? "↔️ 改期"
                                    : null;
                              return (
                                <div
                                  key={occ.key}
                                  role="button"
                                  tabIndex={0}
                                  data-testid="lesson-chip"
                                  data-schedule-id={occ.scheduleId ?? occ.id}
                                  data-occurrence-kind={occ.kind}
                                  data-occurrence-id={occ.id}
                                  data-date-key={occ.dateKey}
                                  data-weekday={occ.weekday}
                                  data-start={occ.startTime}
                                  data-end={occ.endTime}
                                  data-tutor={tutorName}
                                  onPointerDown={(ev) => beginDrag(ev, occ)}
                                  onClick={(ev) => ev.stopPropagation()}
                                  onKeyDown={(ev) => handleChipKeyDown(ev, occ)}
                                  title={`${occ.cls.course.name}／${occ.cls.name}・${tutorName}・${occ.startTime}–${occ.endTime}${occ.note ? `・📝 ${occ.note}` : ""}（撳一下改時間／複製，拖去另一日只影響嗰日；想改每週循環時間請去「課程同班別」頁撳 🗓️ 每週時間）`}
                                  className={`w-full cursor-grab touch-none select-none rounded border border-l-2 border-slate-200 bg-white px-1.5 py-1 text-left text-[11px] leading-tight shadow-sm active:cursor-grabbing ${style.accent} ${
                                    isDragging ? "opacity-30" : ""
                                  }`}
                                >
                                  <div className="flex items-center gap-1">
                                    <span className="truncate font-mono text-[10px] font-medium text-slate-600">
                                      ⏰ {slotLabel(occ)}
                                    </span>
                                    {occ.note && (
                                      <span
                                        data-testid="lesson-note-indicator"
                                        className="shrink-0 text-[10px]"
                                        title={`📝 備註：${occ.note}`}
                                      >
                                        📝
                                      </span>
                                    )}
                                    {kindBadge && (
                                      <span className="ml-auto shrink-0 rounded bg-slate-100 px-1 text-[9px] font-medium text-slate-500">
                                        {kindBadge}
                                      </span>
                                    )}
                                  </div>
                                  {occ.note && (
                                    <div
                                      data-testid="lesson-note-line"
                                      className="truncate text-[10px] text-amber-700"
                                      title={occ.note}
                                    >
                                      📝 {occ.note}
                                    </div>
                                  )}
                                  <div className="truncate font-medium text-slate-900">
                                    {displayName}
                                  </div>
                                  <div className="truncate text-slate-600">
                                    {lesson ? `第${lesson.lessonNo}堂` : ""}
                                    {lesson?.topic ? ` · ${lesson.topic}` : ""}
                                    {room ? ` · ${room}` : ""}
                                    {classKindLabel(occ.cls.kind) ? ` · ${classKindLabel(occ.cls.kind)}` : ""}
                                  </div>
                                  <span
                                    className={`mt-0.5 inline-flex max-w-full items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${style.chip}`}
                                  >
                                    <span aria-hidden="true">
                                      {tutorEmoji(occ.cls.tutor)}
                                    </span>
                                    <span className="truncate">{tutorName}</span>
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>
        </>
      )}

      {/* 跟住 pointer 嘅拖拉 ghost（pointer-events-none，唔會擋住 elementFromPoint） */}
      {ghost && (
        <div
          data-testid="drag-ghost"
          className={`pointer-events-none fixed z-[60] max-w-[220px] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-lg border-2 border-dashed px-2 py-1 text-[11px] font-semibold leading-tight shadow-xl ${
            tutorStyle(ghost.occ.cls.tutor).chip
          }`}
          style={{ left: ghost.x, top: ghost.y }}
        >
          <div className="truncate font-mono">⏰ {slotLabel(ghost.occ)}</div>
          <div className="truncate">📚 {ghost.occ.cls.course.name}</div>
          <div className="truncate">🏫 {ghost.occ.cls.name}</div>
          <div className="truncate">
            {dropDateKey
              ? `↔️ 搬去 ${shortDateLabel(parseDateKey(dropDateKey) ?? new Date())}`
              : "↔️ 拖去另一日"}
          </div>
        </div>
      )}

      {/* 手動設定時間 / 新增課堂面板（撳堂 或 撳空白位） */}
      {panel && (
        <div
          role="dialog"
          aria-label={panel.mode === "edit" ? "手動設定時間" : "新增課堂時間"}
          data-testid="time-panel"
          className="fixed inset-x-3 bottom-3 z-50 mx-auto max-w-sm space-y-3 rounded-xl border border-slate-300 bg-white p-4 text-sm shadow-2xl sm:inset-x-auto sm:right-6 sm:bottom-6 sm:w-[340px]"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold text-slate-900">
              {panel.mode === "edit" ? "✏️ 手動設定時間" : "➕ 新增課堂時間"}
            </h3>
            <button
              type="button"
              onClick={closePanel}
              className="rounded px-1.5 py-0.5 text-slate-500 hover:bg-slate-100"
              aria-label="取消"
            >
              ✖️
            </button>
          </div>

          {panel.mode === "edit" ? (
            panelClass && (
              <div
                className={`rounded-lg border border-l-4 border-slate-200 bg-white p-2 text-xs ${tutorStyle(panelClass.tutor).accent}`}
              >
                <div className="font-medium text-slate-900">
                  {classDisplayName({
                    courseName: panelClass.course.name,
                    tutorName: panelClass.tutor?.name,
                  })}
                </div>
                <div className="text-slate-600">
                  {lessonIndex.get(`${panelClass.id}|${panel.occ.dateKey}`)
                    ? `第${lessonIndex.get(`${panelClass.id}|${panel.occ.dateKey}`)?.lessonNo}堂`
                    : ""}
                </div>
                <span
                  className={`mt-1 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium ${tutorStyle(panelClass.tutor).chip}`}
                >
                  {tutorEmoji(panelClass.tutor)}{" "}
                  {panelClass.tutor?.name ?? "未安排導師"}
                </span>
                <div className="mt-1 text-[11px] text-slate-500">
                  {panel.occ.kind === "extra"
                    ? "📌 單日落堂：只影響呢一日"
                    : panel.occ.kind === "exception"
                      ? `↔️ 改期堂：原本 ${panel.occ.originalDateKey}`
                      : "🔁 循環堂：改動只影響呢一日，其他星期唔變"}
                </div>
              </div>
            )
          ) : (
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-600">班別</span>
              <select
                data-testid="panel-class-select"
                value={panel.classId}
                onChange={(e) => setPanel({ ...panel, classId: e.target.value })}
                className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm"
              >
                {activeClasses.map((cls) => (
                  <option key={cls.id} value={cls.id}>
                    {cls.course.name} · {cls.name} ·{" "}
                    {cls.tutor?.name ?? "未安排導師"}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="grid grid-cols-2 gap-2">
            <label className="col-span-2 block space-y-1">
              <span className="text-xs font-medium text-slate-600">星期</span>
              <select
                data-testid="panel-weekday-select"
                value={panel.date.getDay()}
                onChange={(e) =>
                  setPanel({
                    ...panel,
                    date: nearestDateWithWeekday(panel.date, Number(e.target.value)),
                  })
                }
                className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm"
              >
                {WEEK_ORDER.map((w) => (
                  <option key={w} value={w}>
                    {weekdayName(w)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-600">開始時間</span>
              <input
                type="time"
                data-testid="panel-start-time"
                value={panel.startTime}
                onChange={(e) => {
                  const startTime = e.target.value;
                  const autoEnd = plusOneHour(startTime);
                  setPanel({
                    ...panel,
                    startTime,
                    endTime: autoEnd ?? panel.endTime,
                  });
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-sm"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-600">結束時間</span>
              <input
                type="time"
                data-testid="panel-end-time"
                value={panel.endTime}
                onChange={(e) =>
                  setPanel({ ...panel, endTime: e.target.value })
                }
                className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-sm"
              />
            </label>
          </div>

          {panel.mode === "edit" && (
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-600">課題名</span>
              <input
                type="text"
                data-testid="panel-topic"
                value={panel.topic}
                onChange={(e) => setPanel({ ...panel, topic: e.target.value })}
                placeholder="例如：分數加減"
                maxLength={200}
                className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm"
              />
            </label>
          )}

          <label
            className="block space-y-1"
            title="呢度只改呢一日；想改每週循環時間，去「課程同班別」頁撳 🗓️ 每週時間"
          >
            <span className="text-xs font-medium text-slate-600">📝 備註（選填）</span>
            <input
              type="text"
              data-testid="panel-note"
              value={panel.note}
              onChange={(e) => setPanel({ ...panel, note: e.target.value })}
              placeholder="例如：改去禮堂、帶用具"
              maxLength={200}
              className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm"
            />
          </label>

          {panelError && (
            <div
              role="alert"
              data-testid="panel-error"
              className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800"
            >
              ⚠️ {panelError}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="panel-save"
              onClick={handlePanelSave}
              disabled={saving}
              className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
            >
              {saving
                ? "⏳ 儲存中…"
                : panel.mode === "edit"
                  ? "💾 儲存時間"
                  : "➕ 新增課堂"}
            </button>
            {panel.mode === "edit" && (
              <>
                <button
                  type="button"
                  data-testid="panel-delete"
                  onClick={handlePanelDelete}
                  disabled={saving}
                  className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-sm font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-60"
                >
                  🗑️ 刪除呢節
                </button>
                <button
                  type="button"
                  data-testid="panel-copy"
                  onClick={handlePanelCopy}
                  disabled={saving}
                  className="rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-60"
                >
                  📋 複製課堂
                </button>
              </>
            )}
            <button
              type="button"
              data-testid="panel-cancel"
              onClick={closePanel}
              disabled={saving}
              className="ml-auto rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              ✖️ 取消
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
