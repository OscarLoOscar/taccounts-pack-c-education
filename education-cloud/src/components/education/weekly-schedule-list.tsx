"use client";

import { useMemo, useState } from "react";
import { trpc } from "@/lib/trpc/client";
import { friendlyError } from "@/lib/display";
import {
  CLASS_ROOMS,
  classDisplayName,
  classKindLabel,
  resolveRoom,
} from "@/lib/class-timetable";
import { ErrorNote, WEEKDAY_LABEL, inputClass } from "@/components/education/shared";

const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

type TutorOption = { id: string; name: string; tutorNo: string };

type ClassOption = {
  id: string;
  name: string;
  kind?: string | null;
  room: string | null;
  course: { name: string };
  tutor: { id: string; name: string } | null;
  schedules: Array<{
    id: string;
    weekday: number;
    startTime: string;
    endTime: string;
    room?: string | null;
  }>;
};

type Draft = {
  weekday: number;
  startTime: string;
  endTime: string;
  classId: string;
  tutorId: string;
  room: string;
};

export function WeeklyScheduleList({
  classes,
  tutors,
  onChanged,
}: {
  classes: ClassOption[];
  tutors: TutorOption[];
  onChanged: () => Promise<void>;
}) {
  const createM = trpc.education.schedule.create.useMutation();
  const updateM = trpc.education.schedule.update.useMutation();
  const deleteM = trpc.education.schedule.delete.useMutation();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const firstClass = classes[0];
  const [adding, setAdding] = useState<Draft>({
    weekday: 1,
    startTime: "16:00",
    endTime: "17:30",
    classId: firstClass?.id ?? "",
    tutorId: firstClass?.tutor?.id ?? "",
    room: resolveRoom(null, firstClass?.room) ?? CLASS_ROOMS[0],
  });

  const rows = useMemo(() => {
    const list: Array<Draft & { scheduleId: string; kind: string | null; display: string }> = [];
    for (const cls of classes) {
      for (const s of cls.schedules) {
        list.push({
          scheduleId: s.id,
          weekday: s.weekday,
          startTime: s.startTime,
          endTime: s.endTime,
          classId: cls.id,
          tutorId: cls.tutor?.id ?? "",
          room: resolveRoom(s.room, cls.room) ?? "",
          kind: cls.kind ?? "regular",
          display: classDisplayName({ courseName: cls.course.name, tutorName: cls.tutor?.name }),
        });
      }
    }
    list.sort(
      (a, b) =>
        WEEK_ORDER.indexOf(a.weekday as (typeof WEEK_ORDER)[number]) -
          WEEK_ORDER.indexOf(b.weekday as (typeof WEEK_ORDER)[number]) ||
        a.startTime.localeCompare(b.startTime) ||
        a.display.localeCompare(b.display, "zh-HK"),
    );
    return list;
  }, [classes]);

  function draftOf(row: (typeof rows)[number]): Draft {
    return (
      drafts[row.scheduleId] ?? {
        weekday: row.weekday,
        startTime: row.startTime,
        endTime: row.endTime,
        classId: row.classId,
        tutorId: row.tutorId,
        room: row.room,
      }
    );
  }

  async function saveRow(scheduleId: string, draft: Draft) {
    setError(null);
    setBusy(scheduleId);
    try {
      await updateM.mutateAsync({
        scheduleId,
        weekday: draft.weekday,
        startTime: draft.startTime,
        endTime: draft.endTime,
        room: draft.room,
        tutorId: draft.tutorId || null,
      });
      setDrafts((cur) => {
        const next = { ...cur };
        delete next[scheduleId];
        return next;
      });
      await onChanged();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  async function removeRow(scheduleId: string) {
    if (!window.confirm("確定刪除呢行每週時間？")) return;
    setError(null);
    setBusy(scheduleId);
    try {
      await deleteM.mutateAsync({ scheduleId });
      await onChanged();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  async function addRow() {
    if (!adding.classId) {
      setError("請揀班");
      return;
    }
    if (!adding.room) {
      setError("請選擇課室（Room 1 / Room 2 / Room 3）");
      return;
    }
    setError(null);
    setBusy("add");
    try {
      await createM.mutateAsync({
        classId: adding.classId,
        weekday: adding.weekday,
        startTime: adding.startTime,
        endTime: adding.endTime,
        room: adding.room,
        tutorId: adding.tutorId || null,
      });
      await onChanged();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  function classSelect(value: string, onChange: (classId: string, tutorId: string, room: string) => void) {
    return (
      <select
        className={inputClass}
        value={value}
        onChange={(e) => {
          const cls = classes.find((c) => c.id === e.target.value);
          onChange(e.target.value, cls?.tutor?.id ?? "", resolveRoom(null, cls?.room) ?? CLASS_ROOMS[0]);
        }}
      >
        <option value="">— 揀班 —</option>
        {classes.map((cls) => (
          <option key={cls.id} value={cls.id}>
            {classDisplayName({ courseName: cls.course.name, tutorName: cls.tutor?.name })}
            {cls.kind === "practice" ? " · 操卷班" : ""}
          </option>
        ))}
      </select>
    );
  }

  return (
    <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4" data-testid="weekly-schedule-list">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold text-slate-900">每週堂表 list</h2>
        <span className="text-xs text-slate-500">優先喺呢度 set：星期、period、班、teacher、房。月曆跟呢張 list 出堂。</span>
      </div>
      {error && <ErrorNote message={error} />}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[860px] text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs text-slate-500">
              <th className="px-2 py-2">星期</th>
              <th className="px-2 py-2">開始</th>
              <th className="px-2 py-2">結束</th>
              <th className="px-2 py-2">班</th>
              <th className="px-2 py-2">Teacher</th>
              <th className="px-2 py-2">房</th>
              <th className="px-2 py-2"> </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const draft = draftOf(row);
              const dirty =
                draft.weekday !== row.weekday ||
                draft.startTime !== row.startTime ||
                draft.endTime !== row.endTime ||
                draft.tutorId !== row.tutorId ||
                draft.room !== row.room;
              return (
                <tr key={row.scheduleId} className="border-b border-slate-100" data-testid="weekly-schedule-row">
                  <td className="px-2 py-2">
                    <select
                      className={inputClass}
                      value={draft.weekday}
                      onChange={(e) =>
                        setDrafts((cur) => ({
                          ...cur,
                          [row.scheduleId]: { ...draft, weekday: Number(e.target.value) },
                        }))
                      }
                    >
                      {WEEK_ORDER.map((w) => (
                        <option key={w} value={w}>
                          {WEEKDAY_LABEL[w]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-2 py-2">
                    <input
                      className={inputClass}
                      type="time"
                      value={draft.startTime}
                      onChange={(e) =>
                        setDrafts((cur) => ({
                          ...cur,
                          [row.scheduleId]: { ...draft, startTime: e.target.value },
                        }))
                      }
                    />
                  </td>
                  <td className="px-2 py-2">
                    <input
                      className={inputClass}
                      type="time"
                      value={draft.endTime}
                      onChange={(e) =>
                        setDrafts((cur) => ({
                          ...cur,
                          [row.scheduleId]: { ...draft, endTime: e.target.value },
                        }))
                      }
                    />
                  </td>
                  <td className="px-2 py-2">
                    <div className="text-sm font-medium text-slate-900">{row.display}</div>
                    {classKindLabel(row.kind) && (
                      <div className="text-[11px] text-amber-700">{classKindLabel(row.kind)}</div>
                    )}
                  </td>
                  <td className="px-2 py-2">
                    <select
                      className={inputClass}
                      value={draft.tutorId}
                      onChange={(e) =>
                        setDrafts((cur) => ({
                          ...cur,
                          [row.scheduleId]: { ...draft, tutorId: e.target.value },
                        }))
                      }
                    >
                      <option value="">— 未指定 —</option>
                      {tutors.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-2 py-2">
                    <select
                      className={inputClass}
                      value={draft.room}
                      onChange={(e) =>
                        setDrafts((cur) => ({
                          ...cur,
                          [row.scheduleId]: { ...draft, room: e.target.value },
                        }))
                      }
                    >
                      {CLASS_ROOMS.map((room) => (
                        <option key={room} value={room}>
                          {room}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-2 py-2">
                    <div className="flex gap-1">
                      <button
                        type="button"
                        disabled={!dirty || busy !== null}
                        onClick={() => saveRow(row.scheduleId, draft)}
                        className="rounded-lg bg-blue-600 px-2 py-1 text-xs font-medium text-white disabled:opacity-40"
                      >
                        儲存
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => removeRow(row.scheduleId)}
                        className="rounded-lg border border-slate-300 px-2 py-1 text-xs"
                      >
                        刪除
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            <tr data-testid="weekly-schedule-add">
              <td className="px-2 py-2">
                <select
                  className={inputClass}
                  value={adding.weekday}
                  onChange={(e) => setAdding({ ...adding, weekday: Number(e.target.value) })}
                >
                  {WEEK_ORDER.map((w) => (
                    <option key={w} value={w}>
                      {WEEKDAY_LABEL[w]}
                    </option>
                  ))}
                </select>
              </td>
              <td className="px-2 py-2">
                <input
                  className={inputClass}
                  type="time"
                  value={adding.startTime}
                  onChange={(e) => setAdding({ ...adding, startTime: e.target.value })}
                />
              </td>
              <td className="px-2 py-2">
                <input
                  className={inputClass}
                  type="time"
                  value={adding.endTime}
                  onChange={(e) => setAdding({ ...adding, endTime: e.target.value })}
                />
              </td>
              <td className="px-2 py-2">
                {classSelect(adding.classId, (classId, tutorId, room) =>
                  setAdding({ ...adding, classId, tutorId, room: adding.room || room }),
                )}
              </td>
              <td className="px-2 py-2">
                <select
                  className={inputClass}
                  value={adding.tutorId}
                  onChange={(e) => setAdding({ ...adding, tutorId: e.target.value })}
                >
                  <option value="">— 未指定 —</option>
                  {tutors.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </td>
              <td className="px-2 py-2">
                <select
                  className={inputClass}
                  value={adding.room}
                  onChange={(e) => setAdding({ ...adding, room: e.target.value })}
                >
                  {CLASS_ROOMS.map((room) => (
                    <option key={room} value={room}>
                      {room}
                    </option>
                  ))}
                </select>
              </td>
              <td className="px-2 py-2">
                <button
                  type="button"
                  disabled={busy !== null || classes.length === 0}
                  onClick={addRow}
                  className="rounded-lg bg-slate-900 px-2 py-1 text-xs font-medium text-white disabled:opacity-40"
                >
                  新增
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
