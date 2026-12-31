/**
 * 堂表規則自檢：重疊、3 間房、暑期／恆常標籤、班名、第幾堂。
 * 跑：npx tsx scripts/check-class-timetable.ts
 */
import {
  CLASS_ROOMS,
  classDisplayName,
  isClassRoom,
  canonicalizeRoom,
  lessonNoByDate,
  rankMakeupCandidates,
  resolveRoom,
  seasonLabel,
  timesOverlap,
} from "../src/lib/class-timetable";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

assert(timesOverlap("14:00", "15:30", "14:00", "15:30"), "same slot overlaps");
assert(timesOverlap("14:00", "15:30", "15:00", "16:00"), "partial overlap");
assert(!timesOverlap("14:00", "15:30", "15:30", "17:00"), "touching ends do not overlap");
assert(!timesOverlap("14:00", "15:30", "16:00", "17:00"), "gap does not overlap");

assert(CLASS_ROOMS.length === 3, "exactly 3 rooms");
assert(isClassRoom("Room 1") && isClassRoom("Room 2") && isClassRoom("Room 3"), "fixed rooms");
assert(!isClassRoom("Room 4") && !isClassRoom("1 號課室"), "reject other rooms");
assert(resolveRoom("Room 2", "Room 1") === "Room 2", "schedule room wins");
assert(resolveRoom(null, "Room 1") === "Room 1", "fallback class room");
assert(canonicalizeRoom("1 號課室") === "Room 1", "old room 1 maps");
assert(canonicalizeRoom("2 號課室") === "Room 2", "old room 2 maps");
assert(canonicalizeRoom("3 號課室") === "Room 3", "old room 3 maps");
assert(canonicalizeRoom("實驗室") === null, "unmapped old room stays unknown");
assert(resolveRoom(null, "1 號課室") === "Room 1", "resolve canonicalizes class room");

assert(seasonLabel(7) === "暑期班" && seasonLabel(8) === "暑期班", "Jul-Aug summer");
assert(seasonLabel(6) === "恆常班" && seasonLabel(9) === "恆常班" && seasonLabel(12) === "恆常班", "other months regular");

assert(
  classDisplayName({ courseName: "小學數學補習班", tutorName: "李sir" }) === "「小學數學補習班」-李sir",
  "class name includes teacher",
);
assert(
  classDisplayName({ courseName: "小學數學補習班", tutorName: "黃sir" }) === "「小學數學補習班」-黃sir",
  "second teacher class name",
);

const nos = lessonNoByDate(["2026-12-15", "2026-12-01", "2026-12-08", "2026-12-15"]);
assert(nos.get("2026-12-01") === 1, "first date is lesson 1");
assert(nos.get("2026-12-08") === 2, "second date is lesson 2");
assert(nos.get("2026-12-15") === 3, "third date is lesson 3");

const ranked = rankMakeupCandidates(
  {
    date: "2026-12-15",
    classId: "lei",
    courseId: "math",
    tutorId: "lei-tutor",
    lessonNo: 3,
    topic: "分數加減",
  },
  [
    {
      date: "2026-12-15",
      weekday: 2,
      startTime: "14:00",
      endTime: "15:30",
      classId: "lei",
      courseId: "math",
      tutorId: "lei-tutor",
      kind: "regular",
      lessonNo: 3,
      topic: "分數加減",
    },
    {
      date: "2026-12-17",
      weekday: 4,
      startTime: "16:00",
      endTime: "17:30",
      classId: "lei-b",
      courseId: "math",
      tutorId: "lei-tutor",
      kind: "regular",
      lessonNo: 3,
      topic: "分數加減",
    },
    {
      date: "2026-12-16",
      weekday: 3,
      startTime: "14:00",
      endTime: "15:30",
      classId: "lei",
      courseId: "math",
      tutorId: "lei-tutor",
      kind: "regular",
      lessonNo: 3,
      topic: null,
    },
    {
      date: "2026-12-20",
      weekday: 0,
      startTime: "10:00",
      endTime: "12:00",
      classId: "drill",
      courseId: "drill-course",
      tutorId: "lei-tutor",
      kind: "practice",
      lessonNo: 1,
      topic: null,
    },
    {
      date: "2026-12-18",
      weekday: 5,
      startTime: "14:00",
      endTime: "15:30",
      classId: "wong",
      courseId: "math",
      tutorId: "wong-tutor",
      kind: "regular",
      lessonNo: 3,
      topic: "分數加減",
    },
  ],
);
assert(ranked.map((r) => r.reason).join(",") === "原teacher,原teacher另一班,操卷班", "makeup rank order");
assert(ranked[0]?.date === "2026-12-16", "same class later same progress first");
assert(!ranked.some((r) => r.classId === "wong"), "other teacher excluded from auto rank");

const extraRank = rankMakeupCandidates(
  {
    date: "2026-12-15",
    classId: "lei",
    courseId: "math",
    tutorId: "lei-tutor",
    lessonNo: 3,
    topic: "分數加減",
  },
  [
    {
      date: "2026-12-16",
      weekday: 3,
      startTime: "16:00",
      endTime: "17:00",
      classId: "lei",
      courseId: "math",
      tutorId: "lei-tutor",
      kind: "regular",
      sessionKind: "extra",
      lessonNo: 4,
      topic: null,
    },
    {
      date: "2026-12-17",
      weekday: 4,
      startTime: "16:00",
      endTime: "17:30",
      classId: "lei-b",
      courseId: "math",
      tutorId: "lei-tutor",
      kind: "regular",
      lessonNo: 3,
      topic: "分數加減",
    },
  ],
);
assert(extraRank[0]?.reason === "原teacher" && extraRank[0]?.sessionKind === "extra", "same class extra session is rank 1");

console.log("check-class-timetable: ok");
