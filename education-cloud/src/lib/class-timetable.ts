/** 固定 3 間課室。寫入只接受呢三個值。 */
export const CLASS_ROOMS = ["Room 1", "Room 2", "Room 3"] as const;
export type ClassRoom = (typeof CLASS_ROOMS)[number];

export const CLASS_KINDS = ["regular", "practice"] as const;
export type ClassKind = (typeof CLASS_KINDS)[number];

export function isClassRoom(value: string | null | undefined): value is ClassRoom {
  return CLASS_ROOMS.includes(value as ClassRoom);
}

export function isClassKind(value: string | null | undefined): value is ClassKind {
  return CLASS_KINDS.includes(value as ClassKind);
}

/** 相鄰時段（15:30 完、15:30 開始）唔當重疊。 */
export function timesOverlap(
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string,
): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/** month 用 1–12。7–8 月暑期班，其他月恆常班。 */
export function seasonLabel(month1to12: number): "暑期班" | "恆常班" {
  return month1to12 === 7 || month1to12 === 8 ? "暑期班" : "恆常班";
}

export function classDisplayName(input: {
  courseName: string;
  tutorName?: string | null;
}): string {
  const base = input.courseName.trim() || "未命名課程";
  const tutor = input.tutorName?.trim();
  return tutor ? `「${base}」-${tutor}` : `「${base}」`;
}

export function classKindLabel(kind: string | null | undefined): string | null {
  return kind === "practice" ? "操卷班" : null;
}

/** dates 已按上課日期排好。第 1 堂 = 第一個日期。 */
export function lessonNoByDate(dates: string[]): Map<string, number> {
  const unique = [...new Set(dates)].sort();
  const map = new Map<string, number>();
  unique.forEach((date, i) => map.set(date, i + 1));
  return map;
}

/** 舊名「1 號課室」等轉做 Room 1/2/3；對唔上就 null。 */
export function canonicalizeRoom(value: string | null | undefined): ClassRoom | null {
  const raw = value?.trim() ?? "";
  if (!raw) return null;
  if (isClassRoom(raw)) return raw;
  const n = raw.match(/[123]/)?.[0];
  if (n === "1" || n === "2" || n === "3") return `Room ${n}`;
  return null;
}

export function resolveRoom(
  scheduleRoom: string | null | undefined,
  classRoom: string | null | undefined,
): string | null {
  return canonicalizeRoom(scheduleRoom) ?? canonicalizeRoom(classRoom);
}

export type MakeupCandidate = {
  date: string;
  weekday: number;
  startTime: string;
  endTime: string;
  classId: string;
  courseId: string;
  tutorId: string | null;
  kind: string;
  sessionKind?: "schedule" | "exception" | "extra";
  lessonNo: number;
  topic: string | null;
};

export type RankedMakeupSlot = MakeupCandidate & {
  rank: 1 | 2 | 3;
  reason: "原teacher" | "原teacher另一班" | "操卷班";
};

function topicsClash(
  original: { topic: string | null },
  candidate: { topic: string | null },
): boolean {
  return Boolean(original.topic && candidate.topic && original.topic !== candidate.topic);
}

function sameProgress(
  original: { lessonNo: number; topic: string | null },
  candidate: { lessonNo: number; topic: string | null },
): boolean {
  if (candidate.lessonNo !== original.lessonNo) return false;
  return !topicsClash(original, candidate);
}

function sameClassMakeup(
  original: { lessonNo: number; topic: string | null },
  candidate: MakeupCandidate,
): boolean {
  if (topicsClash(original, candidate)) return false;
  if (candidate.sessionKind === "extra") return true;
  if (original.topic && candidate.topic && original.topic === candidate.topic) return true;
  return sameProgress(original, candidate);
}

/** 原 teacher → 原 teacher 另一班 → 星期六日操卷班。同一 rank 按日期、開始時間。 */
export function rankMakeupCandidates(
  original: {
    date: string;
    classId: string;
    courseId: string;
    tutorId: string | null;
    lessonNo: number;
    topic: string | null;
  },
  candidates: MakeupCandidate[],
): RankedMakeupSlot[] {
  const ranked: RankedMakeupSlot[] = [];
  for (const c of candidates) {
    if (c.date <= original.date) continue;
    if (c.classId === original.classId && sameClassMakeup(original, c)) {
      ranked.push({ ...c, rank: 1, reason: "原teacher" });
      continue;
    }
    if (
      original.tutorId &&
      c.tutorId === original.tutorId &&
      c.classId !== original.classId &&
      c.courseId === original.courseId &&
      c.kind !== "practice" &&
      sameProgress(original, c)
    ) {
      ranked.push({ ...c, rank: 2, reason: "原teacher另一班" });
      continue;
    }
    if (c.kind === "practice" && (c.weekday === 0 || c.weekday === 6)) {
      ranked.push({ ...c, rank: 3, reason: "操卷班" });
    }
  }
  ranked.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.date.localeCompare(b.date) ||
      a.startTime.localeCompare(b.startTime) ||
      a.classId.localeCompare(b.classId),
  );
  return ranked;
}
