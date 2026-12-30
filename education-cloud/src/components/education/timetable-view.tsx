"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  CSSProperties,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { trpc } from "@/lib/trpc/client";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/icons";
import { friendlyError } from "@/lib/display";
import {
  ErrorNote,
  WEEKDAY_LABEL,
  downloadBase64Pdf,
} from "@/components/education/shared";

/** 每週欄位次序：星期一 → 星期日（對應 JS Date.getDay() 0=日） */
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

/** 時間格設定：每小時 56px、15 分鐘一格的拖拉吸附 */
const HOUR_PX = 56;
const PX_PER_MIN = HOUR_PX / 60;
const DEFAULT_RANGE_START = 8 * 60;
const DEFAULT_RANGE_END = 22 * 60;
const SNAP_MIN = 15;
const MIN_DURATION_MIN = 15;
const DRAG_THRESHOLD_PX = 4;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map((n) => Number.parseInt(n, 10));
  return (h || 0) * 60 + (m || 0);
}

function toHHMM(minutes: number): string {
  const total = Math.max(0, Math.min(23 * 60 + 59, Math.round(minutes)));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function snapMin(minutes: number): number {
  return Math.round(minutes / SNAP_MIN) * SNAP_MIN;
}

function shortDate(d: Date): string {
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

/** 每小時一條實線、半小時一條淡線（畫喺每日欄嘅背景） */
const GRID_LINES_BG: CSSProperties = {
  backgroundImage: `repeating-linear-gradient(to bottom, #e2e8f0 0px, #e2e8f0 1px, transparent 1px, transparent ${HOUR_PX}px), repeating-linear-gradient(to bottom, transparent 0px, transparent ${HOUR_PX / 2 - 1}px, #f1f5f9 ${HOUR_PX / 2 - 1}px, #f1f5f9 ${HOUR_PX / 2}px, transparent ${HOUR_PX / 2}px, transparent ${HOUR_PX}px)`,
};

type ScheduleItem = { id: string; weekday: number; startTime: string; endTime: string };

type LessonClass = {
  id: string;
  name: string;
  code: string;
  room: string | null;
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

type Lesson = {
  key: string;
  scheduleId: string;
  weekday: number;
  startTime: string;
  endTime: string;
  cls: LessonClass;
};

type DragMode = "move" | "resize";

type DragPreview = {
  scheduleId: string;
  mode: DragMode;
  weekday: number;
  startMin: number;
  endMin: number;
  lesson: Lesson;
};

type DragState = {
  pointerId: number;
  scheduleId: string;
  mode: DragMode;
  lesson: Lesson;
  startX: number;
  startY: number;
  origWeekday: number;
  origStartMin: number;
  origEndMin: number;
  moved: boolean;
  targetWeekday: number;
  targetStartMin: number;
  targetEndMin: number;
};

type TimePanelState = {
  mode: "edit" | "create";
  scheduleId?: string;
  classId: string;
  weekday: number;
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

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function addDays(d: Date, days: number): Date {
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  next.setDate(next.getDate() + days);
  return next;
}

function dateKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function dateLabel(d: Date): string {
  return `${dateKey(d)} ${weekdayName(d.getDay())}`;
}

function monthLabel(d: Date): string {
  return `${d.getFullYear()}年${d.getMonth() + 1}月`;
}

/** 班別 startDate / endDate（Date 或 ISO 字串）→ YYYY-MM-DD（@db.Date 以 UTC 午夜存） */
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

/** 某日有冇呢一堂：星期吻合 + 班別生效 + 日期喺 startDate～endDate 之內 */
function lessonRunsOn(lesson: Lesson, date: Date): boolean {
  if (lesson.weekday !== date.getDay()) return false;
  if (!isClassActive(lesson.cls)) return false;
  const key = dateKey(date);
  const start = toDateOnlyKey(lesson.cls.startDate);
  const end = toDateOnlyKey(lesson.cls.endDate);
  if (start && key < start) return false;
  if (end && key > end) return false;
  return true;
}

function lessonsOnDate(all: Lesson[], date: Date): Lesson[] {
  return all.filter((lesson) => lessonRunsOn(lesson, date)).sort(byStartTime);
}

const MONTH_VISIBLE_LESSONS = 2;

/** 本星期（星期一至星期日）入面對應 weekday 嘅日期 */
function dateInWeekOf(base: Date, weekday: number): Date {
  const mondayOffset = (base.getDay() + 6) % 7;
  const monday = addDays(base, -mondayOffset);
  return addDays(monday, (weekday + 6) % 7);
}

function byStartTime(a: Lesson, b: Lesson): number {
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
  const updateScheduleMut = trpc.education.schedule.update.useMutation();
  const createScheduleMut = trpc.education.schedule.create.useMutation();
  const deleteScheduleMut = trpc.education.schedule.delete.useMutation();

  const [today] = useState<Date>(() => startOfDay(new Date()));
  const [selectedDate, setSelectedDate] = useState<Date>(() => startOfDay(new Date()));
  const [monthCursor, setMonthCursor] = useState<Date>(
    () => new Date(today.getFullYear(), today.getMonth(), 1),
  );
  const [refreshing, setRefreshing] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  // Apple-Calendar 式每週時間格：拖拉／改長度／手動設定
  const [now, setNow] = useState<Date | null>(null);
  const [dragPreview, setDragPreview] = useState<DragPreview | null>(null);
  const [panel, setPanel] = useState<TimePanelState | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const suppressColumnClickRef = useRef<boolean>(false);

  useEffect(() => {
    const tick = () => setNow(new Date());
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 60_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, []);

  const classes: LessonClass[] = useMemo(
    () => classesQ.data?.classes ?? [],
    [classesQ.data],
  );

  const tutorMap = useMemo(
    () => new Map((tutorsQ.data?.tutors ?? []).map((t) => [t.id, t])),
    [tutorsQ.data],
  );

  const lessons = useMemo(() => {
    const out: Lesson[] = [];
    for (const cls of classes) {
      for (const s of cls.schedules) {
        out.push({
          key: s.id,
          scheduleId: s.id,
          weekday: s.weekday,
          startTime: s.startTime,
          endTime: s.endTime,
          cls,
        });
      }
    }
    return out;
  }, [classes]);

  const activeClasses = useMemo(() => classes.filter(isClassActive), [classes]);

  // 時間格顯示 selectedDate 所在嗰一星期（星期一至星期日）嘅堂
  const weekDays = useMemo(
    () =>
      WEEK_ORDER.map((weekday) => ({
        weekday,
        date: dateInWeekOf(selectedDate, weekday),
      })),
    [selectedDate],
  );

  const weekLessons = useMemo(
    () =>
      lessons.filter((lesson) =>
        lessonRunsOn(lesson, dateInWeekOf(selectedDate, lesson.weekday)),
      ),
    [lessons, selectedDate],
  );

  const weekTutors = useMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number }>();
    for (const lesson of weekLessons) {
      const t = lesson.cls.tutor;
      if (!t) continue;
      const existing = map.get(t.id);
      if (existing) existing.count += 1;
      else map.set(t.id, { id: t.id, name: t.name, count: 1 });
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, "zh-HK"));
  }, [weekLessons]);

  // 時間格範圍：最少 08:00–22:00，有更早／更夜嘅堂就自動延伸
  const { rangeStart, rangeEnd } = useMemo(() => {
    let start = DEFAULT_RANGE_START;
    let end = DEFAULT_RANGE_END;
    for (const lesson of weekLessons) {
      const s = toMinutes(lesson.startTime);
      const e = toMinutes(lesson.endTime);
      if (s < start) start = Math.floor(s / 60) * 60;
      if (e > end) end = Math.min(24 * 60, Math.ceil(e / 60) * 60);
    }
    return { rangeStart: start, rangeEnd: end };
  }, [weekLessons]);

  const totalHeight = (rangeEnd - rangeStart) * PX_PER_MIN;

  const hourMarks = useMemo(() => {
    const out: number[] = [];
    for (let h = rangeStart / 60; h * 60 < rangeEnd && h <= 23; h += 1) out.push(h);
    return out;
  }, [rangeStart, rangeEnd]);

  // 同一日重疊嘅堂並排（簡單分欄）
  const positionByKey = useMemo(() => {
    const map = new Map<string, { col: number; cols: number }>();
    for (const weekday of WEEK_ORDER) {
      const items = weekLessons
        .filter((l) => l.weekday === weekday)
        .map((l) => ({ l, s: toMinutes(l.startTime), e: toMinutes(l.endTime) }))
        .sort((a, b) => a.s - b.s || a.e - b.e || a.l.key.localeCompare(b.l.key));
      let i = 0;
      while (i < items.length) {
        let j = i + 1;
        let clusterEnd = items[i].e;
        while (j < items.length && items[j].s < clusterEnd) {
          clusterEnd = Math.max(clusterEnd, items[j].e);
          j += 1;
        }
        const colEnds: number[] = [];
        const placed: { key: string; col: number }[] = [];
        for (let k = i; k < j; k += 1) {
          const it = items[k];
          let col = colEnds.findIndex((end) => end <= it.s);
          if (col === -1) {
            col = colEnds.length;
            colEnds.push(it.e);
          } else {
            colEnds[col] = it.e;
          }
          placed.push({ key: it.l.key, col });
        }
        const cols = Math.max(1, colEnds.length);
        for (const p of placed) map.set(p.key, { col: p.col, cols });
        i = j;
      }
    }
    return map;
  }, [weekLessons]);

  const selectedWeekday = selectedDate.getDay();
  const dayLessons = useMemo(
    () => lessonsOnDate(lessons, selectedDate),
    [lessons, selectedDate],
  );
  const dayTutors = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>();
    for (const lesson of dayLessons) {
      const t = lesson.cls.tutor;
      if (t && !map.has(t.id)) map.set(t.id, { id: t.id, name: t.name });
    }
    return [...map.values()];
  }, [dayLessons]);

  const todayKey = dateKey(today);
  const selectedKey = dateKey(selectedDate);
  const weekRangeLabel = `${shortDate(weekDays[0].date)} – ${shortDate(weekDays[6].date)}`;
  const weekContainsToday =
    dateKey(dateInWeekOf(selectedDate, today.getDay())) === todayKey;
  const nowMinutes = now ? now.getHours() * 60 + now.getMinutes() : null;
  const nowInRange =
    nowMinutes !== null && nowMinutes >= rangeStart && nowMinutes <= rangeEnd;
  const panelClass = panel
    ? classes.find((c) => c.id === panel.classId) ?? null
    : null;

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

  // 將每週時間表投影落本月每一日（只計生效中 + 日期範圍內嘅班別）
  const monthProjection = useMemo(() => {
    const map = new Map<string, Lesson[]>();
    let total = 0;
    for (const cell of monthCells) {
      if (!cell.date) continue;
      const list = lessonsOnDate(lessons, cell.date);
      if (list.length === 0) continue;
      map.set(cell.key, list);
      total += list.length;
    }
    return { map, total, daysWithLessons: map.size };
  }, [monthCells, lessons]);

  const loading = classesQ.isLoading || tutorsQ.isLoading;
  const queryError = classesQ.error ?? tutorsQ.error;

  async function downloadTimetablePdf() {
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

  function selectDate(d: Date) {
    const day = startOfDay(d);
    setSelectedDate(day);
    setMonthCursor(new Date(day.getFullYear(), day.getMonth(), 1));
  }

  function goToToday() {
    selectDate(new Date());
  }

  function shiftMonth(delta: number) {
    setMonthCursor((cur) => new Date(cur.getFullYear(), cur.getMonth() + delta, 1));
  }

  function shiftWeek(delta: number) {
    selectDate(addDays(selectedDate, delta * 7));
  }

  // ---------- 手動設定時間面板 ----------

  function openEditPanel(lesson: Lesson) {
    setPanelError(null);
    setPanel({
      mode: "edit",
      scheduleId: lesson.scheduleId,
      classId: lesson.cls.id,
      weekday: lesson.weekday,
      startTime: lesson.startTime,
      endTime: lesson.endTime,
    });
  }

  function openCreatePanel(weekday: number, startMinutes: number) {
    if (activeClasses.length === 0) {
      setNotice({
        kind: "error",
        text: "⚠️ 未有生效中嘅班別，請先去「課程同班別」新增班別",
      });
      return;
    }
    const start = clamp(snapMin(startMinutes), rangeStart, 22 * 60 + 45);
    const end = Math.min(start + 60, 23 * 60 + 45);
    setPanelError(null);
    setPanel({
      mode: "create",
      classId: activeClasses[0].id,
      weekday,
      startTime: toHHMM(start),
      endTime: toHHMM(end),
    });
  }

  async function refreshClassList() {
    await utils.education.class.list.invalidate();
  }

  async function handlePanelSave() {
    if (!panel || saving) return;
    setPanelError(null);
    const { startTime, endTime, weekday } = panel;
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
    setSaving(true);
    setNotice({ kind: "busy", text: "⏳ 儲存中…" });
    try {
      if (panel.mode === "edit" && panel.scheduleId) {
        await updateScheduleMut.mutateAsync({
          scheduleId: panel.scheduleId,
          weekday,
          startTime,
          endTime,
        });
        await refreshClassList();
        setNotice({
          kind: "ok",
          text: `✅ 已更新：${weekdayName(weekday)} ${startTime}–${endTime}`,
        });
      } else {
        await createScheduleMut.mutateAsync({
          classId: panel.classId,
          weekday,
          startTime,
          endTime,
        });
        await refreshClassList();
        setNotice({
          kind: "ok",
          text: `➕ 已新增：${weekdayName(weekday)} ${startTime}–${endTime}`,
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
    if (!panel || panel.mode !== "edit" || !panel.scheduleId || saving) return;
    const cls = classes.find((c) => c.id === panel.classId);
    const label = `${cls ? `${cls.course.name}／${cls.name}` : "呢節"}（${weekdayName(panel.weekday)} ${panel.startTime}–${panel.endTime}）`;
    if (!window.confirm(`確定刪除 ${label}？`)) return;
    setSaving(true);
    setPanelError(null);
    setNotice({ kind: "busy", text: "⏳ 儲存中…" });
    try {
      await deleteScheduleMut.mutateAsync({ scheduleId: panel.scheduleId });
      await refreshClassList();
      setNotice({
        kind: "ok",
        text: `🗑️ 已刪除：${weekdayName(panel.weekday)} ${panel.startTime}–${panel.endTime}`,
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

  // ---------- 拖拉（Pointer Events：滑鼠＋觸控） ----------

  function beginDrag(
    e: ReactPointerEvent<HTMLElement>,
    lesson: Lesson,
    mode: DragMode,
  ) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // 忽略
    }
    const startMin = toMinutes(lesson.startTime);
    const endMin = toMinutes(lesson.endTime);
    dragRef.current = {
      pointerId: e.pointerId,
      scheduleId: lesson.scheduleId,
      mode,
      lesson,
      startX: e.clientX,
      startY: e.clientY,
      origWeekday: lesson.weekday,
      origStartMin: startMin,
      origEndMin: endMin,
      moved: false,
      targetWeekday: lesson.weekday,
      targetStartMin: startMin,
      targetEndMin: endMin,
    };
    setNotice(null);
  }

  function handleDragMove(e: ReactPointerEvent<HTMLElement>) {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) <= DRAG_THRESHOLD_PX) return;
    d.moved = true;

    const grid = gridRef.current;
    const gridRect = grid?.getBoundingClientRect();
    if (!gridRect || gridRect.width <= 0) return;

    if (d.mode === "move") {
      const colWidth = gridRect.width / 7;
      const colIdx = clamp(
        Math.floor((e.clientX - gridRect.left) / colWidth),
        0,
        6,
      );
      const duration = d.origEndMin - d.origStartMin;
      const maxStart = Math.max(rangeStart, rangeEnd - duration);
      const targetStart = clamp(
        snapMin(d.origStartMin + dy / PX_PER_MIN),
        rangeStart,
        maxStart,
      );
      d.targetWeekday = WEEK_ORDER[colIdx];
      d.targetStartMin = targetStart;
      d.targetEndMin = targetStart + duration;
    } else {
      const maxEnd = Math.min(rangeEnd, 24 * 60);
      const targetEnd = clamp(
        snapMin(d.origEndMin + dy / PX_PER_MIN),
        d.origStartMin + MIN_DURATION_MIN,
        Math.max(d.origStartMin + MIN_DURATION_MIN, maxEnd),
      );
      d.targetWeekday = d.origWeekday;
      d.targetStartMin = d.origStartMin;
      d.targetEndMin = targetEnd;
    }

    setDragPreview((prev) => {
      if (
        prev &&
        prev.scheduleId === d.scheduleId &&
        prev.mode === d.mode &&
        prev.weekday === d.targetWeekday &&
        prev.startMin === d.targetStartMin &&
        prev.endMin === d.targetEndMin
      ) {
        return prev;
      }
      return {
        scheduleId: d.scheduleId,
        mode: d.mode,
        weekday: d.targetWeekday,
        startMin: d.targetStartMin,
        endMin: d.targetEndMin,
        lesson: d.lesson,
      };
    });
  }

  async function handleDragEnd(e: ReactPointerEvent<HTMLElement>) {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    dragRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // 忽略
    }
    setDragPreview(null);

    if (!d.moved) {
      // 冇拖拉 → 當撳一下，開手動設定面板
      openEditPanel(d.lesson);
      return;
    }

    // 拖完之後嘅 click 唔好當成撳空白位
    suppressColumnClickRef.current = true;
    window.setTimeout(() => {
      suppressColumnClickRef.current = false;
    }, 150);
    const weekdays = WEEKDAY_LABEL;
    if (
      d.targetWeekday === d.origWeekday &&
      d.targetStartMin === d.origStartMin &&
      d.targetEndMin === d.origEndMin
    ) {
      return;
    }
    const startTime = toHHMM(d.targetStartMin);
    const endTime = toHHMM(d.targetEndMin);
    setNotice({ kind: "busy", text: "⏳ 儲存中…" });
    try {
      await updateScheduleMut.mutateAsync({
        scheduleId: d.scheduleId,
        weekday: d.targetWeekday,
        startTime,
        endTime,
      });
      await refreshClassList();
      const action = d.mode === "move" ? "已更新" : "已改長度";
      setNotice({
        kind: "ok",
        text: `✅ ${action}：${weekdays[d.targetWeekday] ?? ""} ${startTime}–${endTime}`,
      });
    } catch (err) {
      setNotice({ kind: "error", text: `⚠️ ${friendlyError(err)}` });
    }
  }

  function handleDragCancel(e: ReactPointerEvent<HTMLElement>) {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    dragRef.current = null;
    setDragPreview(null);
  }

  function handleColumnClick(e: ReactMouseEvent<HTMLDivElement>, weekday: number) {
    if (e.target !== e.currentTarget) return;
    if (suppressColumnClickRef.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const minutes = rangeStart + (e.clientY - rect.top) / PX_PER_MIN;
    openCreatePanel(weekday, minutes);
  }

  async function refreshTimetable() {
    setRefreshing(true);
    try {
      await Promise.all([
        utils.education.class.list.invalidate(),
        utils.education.tutor.list.invalidate(),
      ]);
      await Promise.all([classesQ.refetch(), tutorsQ.refetch()]);
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* 摘要 + 導師顏色圖例 + PDF */}
      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-slate-700">
            📊 本週共 {weekLessons.length} 堂・🧑‍🏫 {weekTutors.length} 位導師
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
            >
              📄 下載時間表 PDF
            </Button>
          </div>
        </div>
        {pdfError && <ErrorNote message={pdfError} />}
        {weekTutors.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-slate-500">🎨 導師顏色：</span>
            {weekTutors.map((t) => {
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

      {!loading && !queryError && lessons.length === 0 && (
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

      {!loading && !queryError && lessons.length > 0 && (
        <>
          {/* 每月月曆 */}
          <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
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
            <div className="overflow-x-auto">
              <div className="min-w-[900px]">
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
                    const isToday = cell.key === todayKey;
                    const isSelected = cell.key === selectedKey;
                    const isWeekend = date.getDay() === 0 || date.getDay() === 6;
                    const cellLessons = monthProjection.map.get(cell.key) ?? [];
                    const visibleLessons = cellLessons.slice(0, MONTH_VISIBLE_LESSONS);
                    const hiddenCount = cellLessons.length - visibleLessons.length;
                    return (
                      <button
                        key={cell.key}
                        type="button"
                        onClick={() => selectDate(date)}
                        aria-pressed={isSelected}
                        title={`睇 ${dateLabel(date)} 嘅堂（${cellLessons.length} 堂）`}
                        className={`flex min-h-[112px] flex-col gap-1 rounded-lg border p-1.5 text-left align-top transition-colors ${
                          isSelected
                            ? "border-blue-500 bg-blue-50/70 ring-2 ring-blue-300"
                            : isToday
                              ? "border-blue-400 bg-blue-50 hover:bg-blue-50/70"
                              : isWeekend
                                ? "border-slate-200 bg-slate-50/70 hover:bg-slate-100"
                                : "border-slate-200 bg-white hover:bg-slate-50"
                        }`}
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
                          {cellLessons.length > 0 && (
                            <span className="ml-auto rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                              {cellLessons.length} 堂
                            </span>
                          )}
                        </div>
                        {cellLessons.length === 0 ? (
                          <span className="text-[11px] text-slate-300">—</span>
                        ) : (
                          <div className="space-y-1">
                            {visibleLessons.map((lesson) => {
                              const style = tutorStyle(lesson.cls.tutor);
                              return (
                                <div
                                  key={lesson.key}
                                  className={`rounded border border-l-2 border-slate-200 bg-white px-1.5 py-1 text-[11px] leading-tight shadow-sm ${style.accent}`}
                                >
                                  <div className="truncate font-mono text-[10px] font-medium text-slate-600">
                                    ⏰ {slotLabel(lesson)}
                                  </div>
                                  <div className="truncate font-medium text-slate-900">
                                    📚 {lesson.cls.course.name}
                                  </div>
                                  <div className="truncate text-slate-600">
                                    🏫 {lesson.cls.name}
                                  </div>
                                  <span
                                    className={`mt-0.5 inline-flex max-w-full items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${style.chip}`}
                                  >
                                    <span aria-hidden="true">
                                      {tutorEmoji(lesson.cls.tutor)}
                                    </span>
                                    <span className="truncate">
                                      {lesson.cls.tutor?.name ?? "未安排導師"}
                                    </span>
                                  </span>
                                </div>
                              );
                            })}
                            {hiddenCount > 0 && (
                              <div className="rounded bg-slate-100 px-1.5 py-0.5 text-center text-[10px] font-medium text-slate-600">
                                +{hiddenCount} 堂
                              </div>
                            )}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>

          {/* 每週時間表（Apple Calendar 式時間格：拖拉／改長度／手動設定） */}
          <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-semibold text-slate-900">🗓️ 每週時間表</h2>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-testid="week-prev"
                  onClick={() => shiftWeek(-1)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
                >
                  ◀️ 上週
                </button>
                <span
                  data-testid="week-range-label"
                  className="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 font-mono text-xs font-semibold text-blue-700"
                >
                  📅 {weekRangeLabel}
                </span>
                <button
                  type="button"
                  data-testid="week-next"
                  onClick={() => shiftWeek(1)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
                >
                  下週 ▶️
                </button>
                <button
                  type="button"
                  onClick={goToToday}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
                >
                  📍 本週
                </button>
              </div>
              <span className="text-xs text-slate-500">
                🖱️ 拖動改日子／時間・拉底邊改長度・撳空白位新增
              </span>
            </div>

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

            <div
              className="max-h-[70vh] overflow-auto rounded-lg border border-slate-200"
              data-testid="week-grid-scroll"
            >
              <div className="min-w-[980px]">
                {/* sticky 星期 header */}
                <div className="sticky top-0 z-30 flex border-b border-slate-200 bg-white">
                  <div className="sticky left-0 z-40 w-14 shrink-0 border-r border-slate-200 bg-white px-1 py-2 text-center text-[10px] font-medium text-slate-400">
                    ⏰
                  </div>
                  {weekDays.map(({ weekday, date }) => {
                    const isToday = dateKey(date) === todayKey;
                    const isSelected = dateKey(date) === selectedKey;
                    return (
                      <button
                        key={weekday}
                        type="button"
                        onClick={() => selectDate(date)}
                        data-testid={`week-header-${weekday}`}
                        className={`min-w-0 flex-1 border-r border-slate-200 px-1 py-1.5 text-center transition-colors last:border-r-0 ${
                          isToday
                            ? "bg-blue-100 text-blue-800"
                            : isSelected
                              ? "bg-slate-100 text-slate-800"
                              : "bg-white text-slate-600 hover:bg-slate-50"
                        }`}
                        title={`睇 ${dateLabel(date)} 嘅堂`}
                      >
                        <div className="truncate text-xs font-semibold">
                          📅 {weekdayName(weekday)}
                        </div>
                        <div className="flex items-center justify-center gap-1 text-[10px]">
                          <span
                            className={
                              isToday ? "font-semibold text-blue-700" : "text-slate-500"
                            }
                          >
                            {date.getMonth() + 1}/{date.getDate()}
                          </span>
                          {isToday && (
                            <span className="rounded-full bg-blue-600 px-1.5 py-0.5 text-[9px] text-white">
                              今日
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* 時間格 body */}
                <div className="flex">
                  {/* 左邊時間尺 */}
                  <div
                    className="sticky left-0 z-20 w-14 shrink-0 border-r border-slate-200 bg-white"
                    style={{ height: totalHeight }}
                  >
                    <div className="relative h-full">
                      {hourMarks.map((h) => (
                        <div
                          key={h}
                          className="absolute right-1 font-mono text-[10px] text-slate-400"
                          style={{
                            top: (h * 60 - rangeStart) * PX_PER_MIN,
                            transform: h === 0 ? "translateY(2px)" : "translateY(-50%)",
                          }}
                        >
                          {String(h).padStart(2, "0")}:00
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* 星期一 → 星期日 7 欄 */}
                  <div
                    ref={gridRef}
                    data-testid="week-grid"
                    data-range-start={rangeStart}
                    className="relative flex min-w-0 flex-1 select-none"
                    style={{ height: totalHeight }}
                  >
                    {weekDays.map(({ weekday, date }) => {
                      const isToday = dateKey(date) === todayKey;
                      const colLessons = weekLessons.filter(
                        (lesson) => lesson.weekday === weekday,
                      );
                      return (
                        <div
                          key={weekday}
                          data-weekday-col={weekday}
                          onClick={(e) => handleColumnClick(e, weekday)}
                          className={`relative min-w-0 flex-1 border-r border-slate-200 last:border-r-0 ${
                            isToday ? "bg-blue-50/60" : "bg-white"
                          }`}
                          style={GRID_LINES_BG}
                        >
                          {colLessons.map((lesson) => {
                            const style = tutorStyle(lesson.cls.tutor);
                            const pos = positionByKey.get(lesson.key) ?? {
                              col: 0,
                              cols: 1,
                            };
                            const s = toMinutes(lesson.startTime);
                            const e = toMinutes(lesson.endTime);
                            const top = (s - rangeStart) * PX_PER_MIN;
                            const height = Math.max(24, (e - s) * PX_PER_MIN);
                            const isDragging =
                              dragPreview?.scheduleId === lesson.scheduleId;
                            const tutorName =
                              lesson.cls.tutor?.name ?? "未安排導師";
                            return (
                              <div
                                key={lesson.key}
                                data-testid="calendar-block"
                                data-schedule-id={lesson.scheduleId}
                                data-weekday={weekday}
                                data-start={lesson.startTime}
                                data-end={lesson.endTime}
                                data-tutor={tutorName}
                                onPointerDown={(ev) =>
                                  beginDrag(ev, lesson, "move")
                                }
                                onPointerMove={handleDragMove}
                                onPointerUp={handleDragEnd}
                                onPointerCancel={handleDragCancel}
                                onClick={(ev) => ev.stopPropagation()}
                                title={`${lesson.cls.course.name}／${lesson.cls.name}・${tutorName}・${lesson.startTime}–${lesson.endTime}（撳一下手動設定時間，拖動改日子／時間）`}
                                className={`group absolute z-10 cursor-grab touch-none select-none overflow-hidden rounded-lg border px-1.5 py-1 text-left text-[10px] leading-tight shadow-sm active:cursor-grabbing ${style.chip} ${
                                  isDragging ? "opacity-30" : ""
                                }`}
                                style={{
                                  top,
                                  height,
                                  left: `calc(${(pos.col / pos.cols) * 100}% + 2px)`,
                                  width: `calc(${100 / pos.cols}% - 4px)`,
                                }}
                              >
                                <div className="truncate font-mono text-[10px] font-semibold">
                                  ⏰ {lesson.startTime}–{lesson.endTime}
                                </div>
                                <div className="truncate font-semibold">
                                  📚 {lesson.cls.course.name}
                                </div>
                                <div className="truncate opacity-90">
                                  🏫 {lesson.cls.name}
                                </div>
                                <div className="truncate font-medium">
                                  {tutorEmoji(lesson.cls.tutor)} {tutorName}
                                </div>
                                {height >= 76 && lesson.cls.room && (
                                  <div className="truncate opacity-80">
                                    🚪 {lesson.cls.room}
                                  </div>
                                )}
                                {/* 底邊 handle：拉上拉落改長度 */}
                                <div
                                  data-testid="resize-handle"
                                  onPointerDown={(ev) =>
                                    beginDrag(ev, lesson, "resize")
                                  }
                                  className="absolute inset-x-0 bottom-0 flex h-2 cursor-ns-resize touch-none items-center justify-center"
                                  title="拉底邊改長度"
                                >
                                  <span className="h-0.5 w-6 rounded-full bg-current opacity-30 group-hover:opacity-60" />
                                </div>
                              </div>
                            );
                          })}

                          {/* 拖拉中嘅預覽 ghost */}
                          {dragPreview &&
                            dragPreview.weekday === weekday &&
                            (() => {
                              const pv = dragPreview;
                              const st = tutorStyle(pv.lesson.cls.tutor);
                              const top =
                                (pv.startMin - rangeStart) * PX_PER_MIN;
                              const height = Math.max(
                                24,
                                (pv.endMin - pv.startMin) * PX_PER_MIN,
                              );
                              return (
                                <div
                                  data-testid="calendar-preview"
                                  className={`pointer-events-none absolute z-20 overflow-hidden rounded-lg border-2 border-dashed px-1.5 py-1 text-[10px] font-semibold leading-tight shadow-md ${st.chip}`}
                                  style={{
                                    top,
                                    height,
                                    left: 2,
                                    right: 2,
                                  }}
                                >
                                  <div className="truncate font-mono">
                                    ⏰ {toHHMM(pv.startMin)}–{toHHMM(pv.endMin)}
                                  </div>
                                  <div className="truncate">
                                    📚 {pv.lesson.cls.course.name}
                                  </div>
                                  <div className="truncate">
                                    {pv.mode === "move" ? "↔️ 搬去" : "↕️ 改長度"}{" "}
                                    {weekdayName(pv.weekday)}
                                  </div>
                                </div>
                              );
                            })()}

                          {/* 現在時間紅線（只喺今日嗰欄） */}
                          {isToday &&
                            weekContainsToday &&
                            nowInRange &&
                            nowMinutes !== null && (
                              <div
                                data-testid="now-line"
                                className="pointer-events-none absolute inset-x-0 z-20"
                                style={{
                                  top: (nowMinutes - rangeStart) * PX_PER_MIN,
                                }}
                              >
                                <div className="relative h-0.5 bg-red-500">
                                  <span className="absolute -left-0.5 -top-1 h-2.5 w-2.5 rounded-full bg-red-500" />
                                  <span className="absolute -top-4 right-1 rounded bg-red-500 px-1 text-[9px] font-semibold text-white">
                                    ⏰ {toHHMM(nowMinutes)}
                                  </span>
                                </div>
                              </div>
                            )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>

            {/* 手動設定時間面板（撳堂 或 撳空白位） */}
            {panel && (
              <div
                role="dialog"
                aria-label={
                  panel.mode === "edit" ? "手動設定時間" : "新增課堂時間"
                }
                data-testid="time-panel"
                className="fixed inset-x-3 bottom-3 z-50 mx-auto max-w-sm space-y-3 rounded-xl border border-slate-300 bg-white p-4 text-sm shadow-2xl sm:inset-x-auto sm:right-6 sm:bottom-6 sm:w-[340px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-semibold text-slate-900">
                    {panel.mode === "edit"
                      ? "✏️ 手動設定時間"
                      : "➕ 新增課堂時間"}
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      setPanel(null);
                      setPanelError(null);
                    }}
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
                        📚 {panelClass.course.name}
                      </div>
                      <div className="text-slate-600">🏫 {panelClass.name}</div>
                      <span
                        className={`mt-1 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium ${tutorStyle(panelClass.tutor).chip}`}
                      >
                        {tutorEmoji(panelClass.tutor)}{" "}
                        {panelClass.tutor?.name ?? "未安排導師"}
                      </span>
                    </div>
                  )
                ) : (
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-600">
                      班別
                    </span>
                    <select
                      data-testid="panel-class-select"
                      value={panel.classId}
                      onChange={(e) =>
                        setPanel({ ...panel, classId: e.target.value })
                      }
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
                    <span className="text-xs font-medium text-slate-600">
                      星期
                    </span>
                    <select
                      data-testid="panel-weekday-select"
                      value={panel.weekday}
                      onChange={(e) =>
                        setPanel({ ...panel, weekday: Number(e.target.value) })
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
                    <span className="text-xs font-medium text-slate-600">
                      開始時間
                    </span>
                    <input
                      type="time"
                      data-testid="panel-start-time"
                      value={panel.startTime}
                      onChange={(e) =>
                        setPanel({ ...panel, startTime: e.target.value })
                      }
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-sm"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-600">
                      結束時間
                    </span>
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
                    <button
                      type="button"
                      data-testid="panel-delete"
                      onClick={handlePanelDelete}
                      disabled={saving}
                      className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-sm font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-60"
                    >
                      🗑️ 刪除呢節
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="panel-cancel"
                    onClick={() => {
                      setPanel(null);
                      setPanelError(null);
                    }}
                    disabled={saving}
                    className="ml-auto rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                  >
                    ✖️ 取消
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* 每日堂表（day view） */}
          <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-semibold text-slate-900">📆 每日堂表</h2>
              <span className="rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 font-mono text-xs font-medium text-blue-700">
                {dateLabel(selectedDate)}
              </span>
              <div className="ml-auto flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => selectDate(addDays(selectedDate, -1))}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
                >
                  ◀️ 上一日
                </button>
                <button
                  type="button"
                  onClick={goToToday}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
                >
                  📍 今日
                </button>
                <button
                  type="button"
                  onClick={() => selectDate(addDays(selectedDate, 1))}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
                >
                  下一日 ▶️
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {WEEK_ORDER.map((weekday) => {
                const active = weekday === selectedWeekday;
                return (
                  <button
                    key={weekday}
                    type="button"
                    onClick={() => selectDate(dateInWeekOf(selectedDate, weekday))}
                    aria-pressed={active}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      active
                        ? "border-blue-600 bg-blue-600 text-white"
                        : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    📅 {weekdayName(weekday)}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-600">
              <span className="font-medium">👥 呢日有堂嘅導師（{dayTutors.length}）：</span>
              {dayTutors.length === 0 ? (
                <span className="text-slate-400">冇</span>
              ) : (
                dayTutors.map((t) => (
                  <span
                    key={t.id}
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium ${tutorStyle(t).chip}`}
                  >
                    {tutorEmoji(t)} {t.name}
                  </span>
                ))
              )}
              <span className="ml-auto text-slate-500">
                📚 共 {dayLessons.length} 堂
              </span>
            </div>

            {dayLessons.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500">
                呢日冇堂 🎉
              </div>
            ) : (
              <ul className="space-y-2">
                {dayLessons.map((lesson) => {
                  const cls = lesson.cls;
                  const style = tutorStyle(cls.tutor);
                  const tutorDetail = cls.tutor
                    ? tutorMap.get(cls.tutor.id) ?? cls.tutor
                    : null;
                  return (
                    <li
                      key={lesson.key}
                      className={`rounded-lg border border-l-4 border-slate-200 bg-white p-3 text-sm shadow-sm ${style.accent}`}
                    >
                      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
                        <div className="w-28 shrink-0 font-mono text-sm font-semibold text-slate-900">
                          ⏰ {slotLabel(lesson)}
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="font-medium text-slate-900">
                            📚 {cls.course.name}
                          </div>
                          <div className="text-xs text-slate-600">
                            🏫 {cls.name}
                            <span className="ml-2 font-mono text-[11px] text-slate-400">
                              {cls.code}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                            {tutorDetail ? (
                              <>
                                <span
                                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium ${style.chip}`}
                                >
                                  {tutorEmoji(tutorDetail)} {tutorDetail.name}
                                  <span className="font-mono text-[10px] opacity-70">
                                    {tutorDetail.tutorNo}
                                  </span>
                                </span>
                                {tutorDetail.speciality && (
                                  <span className="text-slate-600">
                                    🎯 {tutorDetail.speciality}
                                  </span>
                                )}
                                {tutorDetail.phone && (
                                  <span className="text-slate-600">
                                    📞 {tutorDetail.phone}
                                  </span>
                                )}
                              </>
                            ) : (
                              <span
                                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 ${style.chip}`}
                              >
                                ❓ 未安排導師
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                            <span>🚪 課室：{cls.room ?? "未設定課室"}</span>
                            <span>
                              👥 已報：{cls._count.enrollments}
                              {cls.capacity ? ` / ${cls.capacity}` : ""}
                            </span>
                          </div>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
