"use client";

import Link from "next/link";
import { useMemo, useRef, useState, type DragEvent } from "react";
import { trpc } from "@/lib/trpc/client";
import { formatMoney, friendlyError } from "@/lib/display";
import {
  ErrorNote,
  PLAN_LABEL,
  SuccessNote,
  WEEKDAY_LABEL,
} from "@/components/education/shared";

type DragData =
  | { kind: "tutor"; id: string }
  | { kind: "course"; id: string }
  | { kind: "class"; courseId: string; id: string };

type DropMark = { key: string; position: "before" | "after" };

const DRAG_MIME = "application/x-ctb-drag";
const ROW_GRID =
  "grid grid-cols-[minmax(170px,1.4fr)_minmax(150px,1.3fr)_80px_minmax(190px,1.3fr)] items-center gap-2 px-4";

function applyOverride<T extends { id: string }>(items: readonly T[], order: string[] | null): T[] {
  if (!order || order.length === 0) return [...items];
  const byId = new Map(items.map((item) => [item.id, item]));
  const out: T[] = [];
  for (const id of order) {
    const item = byId.get(id);
    if (item) {
      out.push(item);
      byId.delete(id);
    }
  }
  for (const item of items) {
    if (byId.has(item.id)) out.push(item);
  }
  return out;
}

function moveId(ids: string[], dragId: string, targetId: string, after: boolean): string[] {
  if (dragId === targetId) return ids;
  const next = ids.filter((id) => id !== dragId);
  const idx = next.indexOf(targetId);
  if (idx < 0) return ids;
  next.splice(after ? idx + 1 : idx, 0, dragId);
  return next;
}

function scheduleText(schedules: Array<{ weekday: number; startTime: string; endTime: string }>): string {
  if (schedules.length === 0) return "未設定時間表";
  return schedules
    .map((s) => `${WEEKDAY_LABEL[s.weekday] ?? `星期${s.weekday}`} ${s.startTime}–${s.endTime}`)
    .join("；");
}

function leftTarget(e: DragEvent<HTMLElement>): boolean {
  const next = e.relatedTarget as Node | null;
  return !!next && e.currentTarget.contains(next);
}

export function CourseTutorBoard() {
  const utils = trpc.useUtils();
  const coursesQ = trpc.education.course.list.useQuery();
  const classesQ = trpc.education.class.list.useQuery({});
  const tutorsQ = trpc.education.tutor.list.useQuery();

  const assignClassM = trpc.education.class.assignTutor.useMutation();
  const assignCourseM = trpc.education.course.assignTutor.useMutation();
  const reorderCoursesM = trpc.education.course.reorder.useMutation();
  const reorderTutorsM = trpc.education.tutor.reorder.useMutation();
  const reorderClassesM = trpc.education.class.reorder.useMutation();

  // 拖拉排序：優先在畫面上即時反映，成功後以伺服器排序為準
  const [courseOrderOverride, setCourseOrderOverride] = useState<string[] | null>(null);
  const [tutorOrderOverride, setTutorOrderOverride] = useState<string[] | null>(null);
  const [classOrderOverride, setClassOrderOverride] = useState<Record<string, string[]> | null>(null);

  const dragRef = useRef<DragData | null>(null);
  const draggedRef = useRef(false);
  const [dragging, setDragging] = useState<DragData | null>(null);
  const [dropMark, setDropMark] = useState<DropMark | null>(null);
  const [assignHover, setAssignHover] = useState<string | null>(null);
  const [selectedTutorId, setSelectedTutorId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const busy =
    assignClassM.isPending ||
    assignCourseM.isPending ||
    reorderCoursesM.isPending ||
    reorderTutorsM.isPending ||
    reorderClassesM.isPending;

  const orderedCourses = useMemo(
    () => applyOverride(coursesQ.data?.courses ?? [], courseOrderOverride),
    [coursesQ.data, courseOrderOverride],
  );
  const orderedTutors = useMemo(
    () => applyOverride(tutorsQ.data?.tutors ?? [], tutorOrderOverride),
    [tutorsQ.data, tutorOrderOverride],
  );
  const tutorMap = useMemo(
    () => new Map((tutorsQ.data?.tutors ?? []).map((t) => [t.id, t])),
    [tutorsQ.data],
  );
  const selectedTutor = selectedTutorId ? tutorMap.get(selectedTutorId) ?? null : null;

  function classesOf(courseId: string) {
    const list = (classesQ.data?.classes ?? []).filter((c) => c.courseId === courseId);
    return applyOverride(list, classOrderOverride?.[courseId] ?? null);
  }

  const totalClasses = classesQ.data?.classes.length ?? 0;

  // ---- drag lifecycle ----

  function beginDrag(e: DragEvent<HTMLElement>, data: DragData) {
    dragRef.current = data;
    draggedRef.current = true;
    setDragging(data);
    setDropMark(null);
    setAssignHover(null);
    e.dataTransfer.effectAllowed = data.kind === "tutor" ? "copyMove" : "move";
    try {
      e.dataTransfer.setData(DRAG_MIME, JSON.stringify(data));
      e.dataTransfer.setData("text/plain", JSON.stringify(data));
    } catch {
      // 某些瀏覽器唔准寫自訂 MIME，忽略即可
    }
  }

  function endDrag() {
    dragRef.current = null;
    setDragging(null);
    setDropMark(null);
    setAssignHover(null);
    window.setTimeout(() => {
      draggedRef.current = false;
    }, 60);
  }

  function toggleSelectTutor(tutorId: string) {
    if (busy || draggedRef.current) return;
    setNotice(null);
    setSelectedTutorId((prev) => (prev === tutorId ? null : tutorId));
  }

  // ---- assignment ----

  async function doAssignClass(
    cls: { id: string; name: string },
    tutorId: string | null,
    tutorName: string | null,
  ) {
    if (busy) return;
    setNotice(null);
    try {
      await assignClassM.mutateAsync({ classId: cls.id, tutorId });
      await Promise.all([
        utils.education.class.list.invalidate(),
        utils.education.tutor.list.invalidate(),
      ]);
      setNotice({
        ok: true,
        text: tutorId
          ? `✅ 已安排 ${tutorName ?? "導師"} 教「${cls.name}」`
          : `✅ 已清除「${cls.name}」嘅導師`,
      });
    } catch (err) {
      setNotice({ ok: false, text: friendlyError(err) });
    }
  }

  async function doAssignCourse(
    course: { id: string; name: string },
    tutorId: string | null,
    tutorName: string | null,
  ) {
    if (busy) return;
    setNotice(null);
    const courseClasses = (classesQ.data?.classes ?? []).filter((c) => c.courseId === course.id);
    if (courseClasses.length === 0) {
      setNotice({ ok: false, text: "呢個課程仲未有班別，請先新增班別" });
      return;
    }
    if (tutorId) {
      const toOverwrite = courseClasses.filter((c) => c.tutorId && c.tutorId !== tutorId).length;
      if (toOverwrite > 0) {
        const confirmed = window.confirm(
          `課程「${course.name}」有 ${toOverwrite} 個班別已有導師，確定用 ${tutorName ?? "呢位導師"} 覆蓋全部班別？`,
        );
        if (!confirmed) return;
      }
    }
    try {
      await assignCourseM.mutateAsync({ courseId: course.id, tutorId });
      await Promise.all([
        utils.education.class.list.invalidate(),
        utils.education.tutor.list.invalidate(),
      ]);
      setNotice({
        ok: true,
        text: tutorId
          ? `✅ 已將 ${tutorName ?? "導師"} 安排到課程「${course.name}」全部 ${courseClasses.length} 個班別`
          : `✅ 已清除課程「${course.name}」全部班別嘅導師`,
      });
    } catch (err) {
      setNotice({ ok: false, text: friendlyError(err) });
    }
  }

  async function handleTutorDrop(target: "class" | "course", course: { id: string; name: string }, cls?: { id: string; name: string }) {
    const data = dragRef.current;
    if (!data || data.kind !== "tutor") return;
    const tutor = tutorMap.get(data.id);
    if (!tutor) return;
    if (target === "class" && cls) {
      setSelectedTutorId(null);
      await doAssignClass(cls, tutor.id, tutor.name);
    } else {
      setSelectedTutorId(null);
      await doAssignCourse(course, tutor.id, tutor.name);
    }
  }

  // ---- reorder ----

  async function commitCourseOrder(next: string[]) {
    const prev = courseOrderOverride;
    setCourseOrderOverride(next);
    setNotice(null);
    try {
      await reorderCoursesM.mutateAsync({ ids: next });
      await utils.education.course.list.invalidate();
      setCourseOrderOverride(null);
      setNotice({ ok: true, text: "✅ 已儲存課程次序" });
    } catch (err) {
      setCourseOrderOverride(prev);
      setNotice({ ok: false, text: friendlyError(err) });
    }
  }

  async function commitTutorOrder(next: string[]) {
    const prev = tutorOrderOverride;
    setTutorOrderOverride(next);
    setNotice(null);
    try {
      await reorderTutorsM.mutateAsync({ ids: next });
      await utils.education.tutor.list.invalidate();
      setTutorOrderOverride(null);
      setNotice({ ok: true, text: "✅ 已儲存導師次序" });
    } catch (err) {
      setTutorOrderOverride(prev);
      setNotice({ ok: false, text: friendlyError(err) });
    }
  }

  async function commitClassOrder(courseId: string, next: string[]) {
    const prev = classOrderOverride;
    setClassOrderOverride({ ...(classOrderOverride ?? {}), [courseId]: next });
    setNotice(null);
    try {
      await reorderClassesM.mutateAsync({ courseId, ids: next });
      await utils.education.class.list.invalidate();
      setClassOrderOverride(null);
      setNotice({ ok: true, text: "✅ 已儲存班別次序" });
    } catch (err) {
      setClassOrderOverride(prev);
      setNotice({ ok: false, text: friendlyError(err) });
    }
  }

  const loading = coursesQ.isLoading || classesQ.isLoading || tutorsQ.isLoading;
  const queryError = coursesQ.error ?? classesQ.error ?? tutorsQ.error;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-4 text-sm">
        <span className="font-medium text-slate-700">
          📚 {orderedCourses.length} 個課程・🏫 {totalClasses} 個班別・🧑‍🏫 {orderedTutors.length} 位導師
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          <Link
            href="/dashboard/courses"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
          >
            ➕ 新增課程／班別
          </Link>
          <Link
            href="/dashboard/tutors"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
          >
            ➕ 新增導師
          </Link>
        </div>
      </div>

      {loading && <p className="text-sm text-slate-500">⏳ 載入中…</p>}
      {queryError && <ErrorNote message={friendlyError(queryError)} />}
      {(busy || notice) && (
        <div className="space-y-2">
          {busy && (
            <p role="status" className="text-sm text-slate-500">
              ⏳ 儲存中…
            </p>
          )}
          {notice && (notice.ok ? <SuccessNote message={notice.text} /> : <ErrorNote message={notice.text} />)}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[290px_minmax(0,1fr)]">
        {/* 導師池 */}
        <aside className="h-fit space-y-3 rounded-xl border border-slate-200 bg-white p-4 lg:sticky lg:top-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-semibold text-slate-900">🧑‍🏫 導師池（{orderedTutors.length}）</h2>
            {selectedTutor && (
              <button
                type="button"
                onClick={() => setSelectedTutorId(null)}
                className="rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 hover:text-slate-700"
              >
                ✖️ 取消選擇
              </button>
            )}
          </div>
          <p className="text-xs text-slate-500">
            ✋ 拖導師卡去班別或課程標題＝安排導師；拖動 ⠿ 可調整導師次序
          </p>
          {selectedTutor && (
            <p className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-700">
              👉 已揀「{selectedTutor.name}」：點班別安排，或點課程標題一次過安排全課程
            </p>
          )}
          {orderedTutors.length === 0 ? (
            <p className="rounded-lg border border-dashed border-slate-300 px-3 py-4 text-center text-xs text-slate-400">
              仲未有導師，去{" "}
              <Link href="/dashboard/tutors" className="text-blue-600 underline">
                🧑‍🏫 導師管理
              </Link>{" "}
              新增啦。
            </p>
          ) : (
            <ul className="space-y-2">
              {orderedTutors.map((t) => {
                const mark = dropMark?.key === `tutor:${t.id}` ? dropMark.position : null;
                const selected = selectedTutorId === t.id;
                return (
                  <li key={t.id} className="relative">
                    {mark === "before" && (
                      <div className="absolute -top-1.5 left-0 right-0 z-10 h-1 rounded bg-blue-500" />
                    )}
                    <div
                      draggable={!busy}
                      onDragStart={(e) => beginDrag(e, { kind: "tutor", id: t.id })}
                      onDragEnd={endDrag}
                      onClick={() => toggleSelectTutor(t.id)}
                      onDragOver={(e) => {
                        const d = dragRef.current;
                        if (!d || d.kind !== "tutor" || d.id === t.id) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                        const rect = e.currentTarget.getBoundingClientRect();
                        const after = e.clientY > rect.top + rect.height / 2;
                        setAssignHover(null);
                        setDropMark((prev) =>
                          prev?.key === `tutor:${t.id}` && prev.position === (after ? "after" : "before")
                            ? prev
                            : { key: `tutor:${t.id}`, position: after ? "after" : "before" },
                        );
                      }}
                      onDragLeave={(e) => {
                        if (leftTarget(e)) return;
                        setDropMark((prev) => (prev?.key === `tutor:${t.id}` ? null : prev));
                      }}
                      onDrop={(e) => {
                        const d = dragRef.current;
                        if (!d || d.kind !== "tutor" || d.id === t.id) return;
                        e.preventDefault();
                        e.stopPropagation();
                        const rect = e.currentTarget.getBoundingClientRect();
                        const after = e.clientY > rect.top + rect.height / 2;
                        const next = moveId(
                          orderedTutors.map((x) => x.id),
                          d.id,
                          t.id,
                          after,
                        );
                        endDrag();
                        if (next.length === orderedTutors.length) void commitTutorOrder(next);
                      }}
                      className={`flex cursor-grab select-none items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors active:cursor-grabbing ${
                        selected
                          ? "border-blue-500 bg-blue-50 ring-2 ring-blue-200"
                          : dragging?.kind === "tutor" && dragging.id === t.id
                            ? "border-blue-300 bg-slate-50 opacity-60"
                            : "border-slate-200 bg-white hover:border-blue-300 hover:bg-slate-50"
                      } ${busy ? "pointer-events-none opacity-70" : ""}`}
                      title="拖去班別／課程標題安排導師；或點一下再點班別"
                    >
                      <span aria-hidden="true" className="shrink-0 text-slate-400">
                        ⠿
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-slate-900">{t.name}</div>
                        <div className="truncate text-xs text-slate-500">
                          {t.tutorNo}
                          {t.speciality ? ` · ${t.speciality}` : ""}
                        </div>
                      </div>
                      <span className="shrink-0 whitespace-nowrap rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-600">
                        📚 {t._count?.classes ?? 0} 班
                      </span>
                    </div>
                    {mark === "after" && (
                      <div className="absolute -bottom-1.5 left-0 right-0 z-10 h-1 rounded bg-blue-500" />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        {/* 課程 × 導師 表 */}
        <section className="space-y-3">
          {!loading && !coursesQ.error && orderedCourses.length === 0 && (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
              仲未有課程，去{" "}
              <Link href="/dashboard/courses" className="text-blue-600 underline">
                📚 課程同班別
              </Link>{" "}
              新增課程同班別先啦。
            </div>
          )}
          {orderedCourses.map((course) => {
            const courseMark = dropMark?.key === `course:${course.id}` ? dropMark.position : null;
            const courseClasses = classesOf(course.id);
            const courseHover = assignHover === `course:${course.id}`;
            return (
              <div key={course.id} className="relative">
                {courseMark === "before" && (
                  <div className="absolute -top-2 left-0 right-0 z-10 h-1.5 rounded bg-blue-500" />
                )}
                <div
                  className={`rounded-xl border bg-white shadow-sm ${
                    dragging?.kind === "course" && dragging.id === course.id
                      ? "border-blue-300 opacity-60"
                      : courseMark
                        ? "border-blue-300"
                        : "border-slate-200"
                  }`}
                  onDragOver={(e) => {
                    const d = dragRef.current;
                    if (!d || d.kind !== "course" || d.id === course.id) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    const rect = e.currentTarget.getBoundingClientRect();
                    const after = e.clientY > rect.top + rect.height / 2;
                    setAssignHover(null);
                    setDropMark((prev) =>
                      prev?.key === `course:${course.id}` && prev.position === (after ? "after" : "before")
                        ? prev
                        : { key: `course:${course.id}`, position: after ? "after" : "before" },
                    );
                  }}
                  onDragLeave={(e) => {
                    if (leftTarget(e)) return;
                    setDropMark((prev) => (prev?.key === `course:${course.id}` ? null : prev));
                  }}
                  onDrop={(e) => {
                    const d = dragRef.current;
                    if (d && d.kind === "course" && d.id !== course.id) {
                      e.preventDefault();
                      const rect = e.currentTarget.getBoundingClientRect();
                      const after = e.clientY > rect.top + rect.height / 2;
                      const next = moveId(
                        orderedCourses.map((c) => c.id),
                        d.id,
                        course.id,
                        after,
                      );
                      endDrag();
                      if (next.length === orderedCourses.length) void commitCourseOrder(next);
                      return;
                    }
                    endDrag();
                  }}
                >
                  {/* 課程標題（可拖導師入嚟：一次過安排全課程） */}
                  <div
                    onClick={() => {
                      if (selectedTutor && !busy) void doAssignCourse(course, selectedTutor.id, selectedTutor.name);
                    }}
                    onDragOver={(e) => {
                      const d = dragRef.current;
                      if (!d || d.kind !== "tutor") return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "copy";
                      setDropMark(null);
                      setAssignHover(`course:${course.id}`);
                    }}
                    onDragLeave={(e) => {
                      if (leftTarget(e)) return;
                      setAssignHover((prev) => (prev === `course:${course.id}` ? null : prev));
                    }}
                    onDrop={(e) => {
                      const d = dragRef.current;
                      if (!d || d.kind !== "tutor") return;
                      e.preventDefault();
                      e.stopPropagation();
                      void handleTutorDrop("course", course);
                      endDrag();
                    }}
                    className={`flex flex-wrap items-center gap-2 rounded-t-xl border-b border-slate-100 px-4 py-3 transition-colors ${
                      courseHover ? "bg-blue-50 ring-2 ring-inset ring-blue-400" : "bg-slate-50/60"
                    } ${selectedTutor && !busy ? "cursor-pointer hover:bg-blue-50/60" : ""}`}
                  >
                    <span
                      draggable={!busy}
                      onClick={(e) => e.stopPropagation()}
                      onDragStart={(e) => {
                        e.stopPropagation();
                        beginDrag(e, { kind: "course", id: course.id });
                      }}
                      onDragEnd={endDrag}
                      className="shrink-0 cursor-grab select-none px-1 text-slate-400 active:cursor-grabbing"
                      title="拖動排序課程"
                    >
                      ⠿
                    </span>
                    <h2 className="font-semibold text-slate-900">📚 {course.name}</h2>
                    <span className="font-mono text-xs text-slate-500">{course.code}</span>
                    <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700">
                      {PLAN_LABEL[course.planType] ?? course.planType}
                    </span>
                    <span className="text-sm font-medium text-slate-700">{formatMoney(course.fee)}</span>
                    <span className="text-xs text-slate-500">🏫 {courseClasses.length} 班</span>
                    <span className="ml-auto text-[11px] text-slate-400">
                      {selectedTutor && !busy
                        ? `👉 點呢度＝安排「${selectedTutor.name}」教全課程`
                        : "🧲 拖導師去標題＝安排全課程"}
                    </span>
                  </div>

                  {/* 班別列表 */}
                  {courseClasses.length === 0 ? (
                    <p className="px-4 py-5 text-center text-sm text-slate-400">
                      呢個課程仲未有班別，去「📚 課程同班別」新增班別啦。
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <div className="min-w-[620px] pb-1">
                        <div className={`${ROW_GRID} py-2 text-xs font-medium text-slate-500`}>
                          <span>班別</span>
                          <span>時間／課室</span>
                          <span>已報學生</span>
                          <span>導師</span>
                        </div>
                        {courseClasses.map((cls) => {
                          const key = `class:${cls.id}`;
                          const mark = dropMark?.key === key ? dropMark.position : null;
                          const hover = assignHover === key;
                          const enrolled = cls._count?.enrollments ?? 0;
                          return (
                            <div
                              key={cls.id}
                              onClick={() => {
                                if (selectedTutor && !busy) {
                                  setSelectedTutorId(null);
                                  void doAssignClass(cls, selectedTutor.id, selectedTutor.name);
                                }
                              }}
                              onDragOver={(e) => {
                                const d = dragRef.current;
                                if (!d || d.id === cls.id) return;
                                if (d.kind === "tutor") {
                                  e.preventDefault();
                                  e.dataTransfer.dropEffect = "copy";
                                  setDropMark(null);
                                  setAssignHover(key);
                                  return;
                                }
                                if (d.kind === "class" && d.courseId === course.id) {
                                  e.preventDefault();
                                  e.dataTransfer.dropEffect = "move";
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  const after = e.clientY > rect.top + rect.height / 2;
                                  setAssignHover(null);
                                  setDropMark((prev) =>
                                    prev?.key === key && prev.position === (after ? "after" : "before")
                                      ? prev
                                      : { key, position: after ? "after" : "before" },
                                  );
                                }
                              }}
                              onDragLeave={(e) => {
                                if (leftTarget(e)) return;
                                setAssignHover((prev) => (prev === key ? null : prev));
                                setDropMark((prev) => (prev?.key === key ? null : prev));
                              }}
                              onDrop={(e) => {
                                const d = dragRef.current;
                                if (!d) return;
                                if (d.kind === "tutor") {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  void handleTutorDrop("class", course, cls);
                                  endDrag();
                                  return;
                                }
                                if (d.kind === "class" && d.courseId === course.id && d.id !== cls.id) {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  const after = e.clientY > rect.top + rect.height / 2;
                                  const next = moveId(
                                    courseClasses.map((c) => c.id),
                                    d.id,
                                    cls.id,
                                    after,
                                  );
                                  endDrag();
                                  if (next.length === courseClasses.length) void commitClassOrder(course.id, next);
                                }
                              }}
                              className={`${ROW_GRID} relative border-t border-slate-100 py-2.5 text-sm transition-colors ${
                                mark
                                  ? "bg-blue-50/40"
                                  : hover
                                    ? "bg-blue-50 ring-2 ring-inset ring-blue-400"
                                    : selectedTutor && !busy
                                      ? "cursor-pointer hover:bg-blue-50/50"
                                      : "hover:bg-slate-50/60"
                              } ${dragging?.kind === "class" && dragging.id === cls.id ? "opacity-60" : ""}`}
                            >
                              {mark === "before" && (
                                <div className="absolute -top-0.5 left-0 right-0 z-10 h-1 rounded bg-blue-500" />
                              )}
                              <div className="flex min-w-0 items-center gap-2">
                                <span
                                  draggable={!busy}
                                  onClick={(e) => e.stopPropagation()}
                                  onDragStart={(e) => {
                                    e.stopPropagation();
                                    beginDrag(e, { kind: "class", courseId: course.id, id: cls.id });
                                  }}
                                  onDragEnd={endDrag}
                                  className="shrink-0 cursor-grab select-none px-1 text-slate-400 active:cursor-grabbing"
                                  title="拖動排序班別"
                                >
                                  ⠿
                                </span>
                                <div className="min-w-0">
                                  <div className="truncate font-medium text-slate-900">🏫 {cls.name}</div>
                                  <div className="font-mono text-[11px] text-slate-500">{cls.code}</div>
                                </div>
                              </div>
                              <div className="min-w-0 text-xs text-slate-600">
                                <div className="truncate" title={scheduleText(cls.schedules)}>
                                  🗓️ {scheduleText(cls.schedules)}
                                </div>
                                <div className="truncate text-slate-500">
                                  📍 {cls.room ?? "未設定課室"}
                                </div>
                              </div>
                              <div className="text-xs text-slate-600">
                                👥 {enrolled}
                                {cls.capacity ? ` / ${cls.capacity}` : ""}
                              </div>
                              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                {cls.tutor ? (
                                  <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-green-200 bg-green-50 px-2.5 py-1 text-xs font-medium text-green-700">
                                    🧑‍🏫 <span className="truncate">{cls.tutor.name}</span>
                                    <span className="font-mono text-[10px] opacity-70">
                                      {cls.tutor.tutorNo}
                                    </span>
                                  </span>
                                ) : (
                                  <span className="inline-flex rounded-full border border-dashed border-slate-300 px-2.5 py-1 text-xs text-slate-400">
                                    未安排導師
                                  </span>
                                )}
                                {cls.tutor && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void doAssignClass(cls, null, null);
                                    }}
                                    className="rounded-md px-1.5 py-1 text-[11px] text-slate-500 hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                                    title="清除呢班嘅導師"
                                  >
                                    ✖️ 清除導師
                                  </button>
                                )}
                              </div>
                              {mark === "after" && (
                                <div className="absolute -bottom-0.5 left-0 right-0 z-10 h-1 rounded bg-blue-500" />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
                {courseMark === "after" && (
                  <div className="absolute -bottom-2 left-0 right-0 z-10 h-1.5 rounded bg-blue-500" />
                )}
              </div>
            );
          })}
        </section>
      </div>
    </div>
  );
}
