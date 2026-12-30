"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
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

type ScheduleItem = { weekday: number; startTime: string; endTime: string };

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
  weekday: number;
  startTime: string;
  endTime: string;
  cls: LessonClass;
};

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

  const [today] = useState<Date>(() => startOfDay(new Date()));
  const [selectedDate, setSelectedDate] = useState<Date>(() => startOfDay(new Date()));
  const [monthCursor, setMonthCursor] = useState<Date>(
    () => new Date(today.getFullYear(), today.getMonth(), 1),
  );
  const [refreshing, setRefreshing] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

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
          key: `${cls.id}:${s.weekday}:${s.startTime}:${s.endTime}`,
          weekday: s.weekday,
          startTime: s.startTime,
          endTime: s.endTime,
          cls,
        });
      }
    }
    return out;
  }, [classes]);

  const slots = useMemo(() => {
    const map = new Map<string, { startTime: string; endTime: string }>();
    for (const lesson of lessons) {
      map.set(`${lesson.startTime}|${lesson.endTime}`, {
        startTime: lesson.startTime,
        endTime: lesson.endTime,
      });
    }
    return [...map.values()].sort(
      (a, b) =>
        a.startTime.localeCompare(b.startTime) || a.endTime.localeCompare(b.endTime),
    );
  }, [lessons]);

  const weekTutors = useMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number }>();
    for (const lesson of lessons) {
      const t = lesson.cls.tutor;
      if (!t) continue;
      const existing = map.get(t.id);
      if (existing) existing.count += 1;
      else map.set(t.id, { id: t.id, name: t.name, count: 1 });
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, "zh-HK"));
  }, [lessons]);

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

  // 每格 (時段 × 星期) 嘅堂
  const gridCell = useMemo(() => {
    const map = new Map<string, Lesson[]>();
    for (const lesson of lessons) {
      const key = `${lesson.startTime}|${lesson.endTime}|${lesson.weekday}`;
      const list = map.get(key);
      if (list) list.push(lesson);
      else map.set(key, [lesson]);
    }
    for (const list of map.values()) list.sort(byStartTime);
    return map;
  }, [lessons]);

  const todayKey = dateKey(today);
  const selectedKey = dateKey(selectedDate);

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

  function goToWeekday(weekday: number) {
    selectDate(dateInWeekOf(today, weekday));
  }

  function goToToday() {
    selectDate(new Date());
  }

  function shiftMonth(delta: number) {
    setMonthCursor((cur) => new Date(cur.getFullYear(), cur.getMonth() + delta, 1));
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
            📊 本週共 {lessons.length} 堂・🧑‍🏫 {weekTutors.length} 位導師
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

          {/* 每週時間表 grid */}
          <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-semibold text-slate-900">🗓️ 每週時間表</h2>
              <span className="text-xs text-slate-500">
                撳任何一堂可以跳去嗰日嘅每日堂表 👇
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[920px] border-separate border-spacing-0 text-sm">
                <thead>
                  <tr>
                    <th className="w-28 rounded-tl-lg border border-slate-200 bg-slate-50 px-2 py-2 text-left text-xs font-medium text-slate-500">
                      ⏰ 時間
                    </th>
                    {WEEK_ORDER.map((weekday) => {
                      const isToday = weekday === today.getDay();
                      const isSelected = weekday === selectedWeekday;
                      return (
                        <th
                          key={weekday}
                          className={`border-t border-r border-slate-200 px-2 py-2 text-center text-xs font-medium ${
                            isToday
                              ? "bg-blue-100 text-blue-800"
                              : "bg-slate-50 text-slate-600"
                          } ${weekday === WEEK_ORDER[WEEK_ORDER.length - 1] ? "rounded-tr-lg" : ""} ${
                            isSelected && !isToday ? "bg-slate-100" : ""
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => goToWeekday(weekday)}
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-white/70"
                            title={`睇${weekdayName(weekday)}嘅堂`}
                          >
                            📅 {weekdayName(weekday)}
                            {isToday && (
                              <span className="rounded-full bg-blue-600 px-1.5 py-0.5 text-[10px] text-white">
                                今日
                              </span>
                            )}
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {slots.map((slot) => (
                    <tr key={slotLabel(slot)}>
                      <td className="border-b border-l border-slate-200 bg-slate-50/60 px-2 py-2 align-top font-mono text-xs font-medium text-slate-700">
                        {slotLabel(slot)}
                      </td>
                      {WEEK_ORDER.map((weekday) => {
                        const cellLessons =
                          gridCell.get(`${slot.startTime}|${slot.endTime}|${weekday}`) ?? [];
                        const isToday = weekday === today.getDay();
                        return (
                          <td
                            key={weekday}
                            className={`border-b border-r border-slate-200 p-1.5 align-top ${
                              isToday ? "bg-blue-50/60" : ""
                            }`}
                          >
                            {cellLessons.length === 0 ? (
                              <div className="min-h-[52px]" aria-hidden="true" />
                            ) : (
                              <div className="space-y-1.5">
                                {cellLessons.map((lesson) => {
                                  const style = tutorStyle(lesson.cls.tutor);
                                  return (
                                    <button
                                      key={lesson.key}
                                      type="button"
                                      onClick={() => goToWeekday(weekday)}
                                      className={`block w-full rounded-lg border border-l-4 border-slate-200 bg-white p-2 text-left text-xs shadow-sm transition-colors hover:bg-slate-50 ${style.accent}`}
                                      title={`${lesson.cls.course.name}／${lesson.cls.name}・${lesson.cls.tutor?.name ?? "未安排導師"}`}
                                    >
                                      <div className="truncate font-medium text-slate-900">
                                        📚 {lesson.cls.course.name}
                                      </div>
                                      <div className="truncate text-slate-600">
                                        🏫 {lesson.cls.name}
                                      </div>
                                      <div className="mt-1">
                                        <span
                                          className={`inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 font-medium ${style.chip}`}
                                        >
                                          <span aria-hidden="true">
                                            {tutorEmoji(lesson.cls.tutor)}
                                          </span>
                                          <span className="truncate">
                                            {lesson.cls.tutor?.name ?? "未安排導師"}
                                          </span>
                                        </span>
                                      </div>
                                      <div className="mt-1 truncate text-slate-500">
                                        🚪 {lesson.cls.room ?? "未設定課室"}
                                      </div>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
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
