---
name: verify-education-leave-quota
description: Formal bounded verification of Pack C (education-cloud) leave-quota enforcement in recordAttendance / attendancePeriodRange. Use when a change touches 請假配額 (maxLeavePerTerm), recordAttendance, attendancePeriodRange, computeEnrollmentBalances, or attendance period logic.
---

# Verify education leave-quota enforcement (`recordAttendance`)

## What is verified (plain words)

**Promise:** when staff record a `LEAVE` (請假) for a session date `d`, whether it is accepted or rejected depends only on the leaves already recorded **in the attendance period that contains `d`** (MONTHLY plan = the calendar month of `d`; PER_TERM / PER_LESSON = the enrollment range). A course with `maxLeavePerTerm = N` must never end up with more than N leaves in a period, and a valid leave in an under-quota period must never be rejected because of leaves in a different period.

**Harm if broken:** the wrong leave is rejected (parent/student wrongly denied 請假, staff told「已達上限」when the target month has zero leaves) or extra leaves sneak in beyond `maxLeavePerTerm` (quota is unenforceable; balances/parent-portal show `leaveOverQuota` later).

## Tool and why

No formal verifier exists for this TypeScript/Next.js stack (no TLA+/Dafny/Z3 setup in the repo), so this uses **bounded exhaustive input generation against the real service code**: a `tsx` script drives the real `recordAttendance` / `attendancePeriodRange` / `enrollStudent` / `createCourse` / `createStudent` functions against a throwaway PostgreSQL database created per run (Prisma migrations applied). It enumerates every combination in the stated bounds and checks the property after each call. One command, ~10s, no extra dependencies (reuses the repo's `prisma`, `tsx`, Postgres).

## Covered code and sync commit

- Covered: `education-cloud/src/server/services/education.ts`
  - `recordAttendance` — leave check (`if (status === "LEAVE")` block, `attendancePeriodRange(enrollment, new Date())`, `usedLeaves >= maxLeaves`)
  - `attendancePeriodRange` — period definition per `EducationPlanType`
  - `createCourse`, `enrollStudent`, `createStudent` — fixture setup only
- **Sync commit: `d36223f`** (pack-c-education `main`). Verified to describe the code at this commit.
- Move the sync commit forward **only after** you confirm the verification still describes the covered code (re-read the covered lines; if the period contract changed intentionally, update `scripts/check.ts` model first).

## Bounds and assumptions (scope)

- Plans: `MONTHLY`, `PER_TERM`, `PER_LESSON`.
- Quotas: `maxLeavePerTerm` ∈ {`null` (unlimited), 0, 1, 2}.
- Fixture leaves: directly inserted `AttendanceRecord` rows (`status: LEAVE`) in the previous and current month relative to runtime "today" (UTC), 0..min(quota,2) each month, on days 10/17 (prev) and 7/14 (current).
- Target call: real `recordAttendance(..., status: "LEAVE")` on day 20 of previous / current / next month (207 cases total).
- Contract used by the model: period containing `d` = calendar month of `d` (UTC) for `MONTHLY`; `enrollment.startDate .. enrollment.endDate` inclusive for `PER_TERM` / `PER_LESSON`. This matches the documented meaning of `attendancePeriodRange(enrollment, now)` applied to `d` as the reference date.
- **Not covered:** concurrency, time zones other than UTC dates, `computeEnrollmentBalances` display math, non-LEAVE statuses, change of `maxLeavePerTerm` between records, quotas > 2, enrollment periods spanning >1 year, `tutor app` API wrapper.

## How to run

```bash
bash .claude/skills/verify-education-leave-quota/scripts/run.sh
```

Requirements: local PostgreSQL reachable (`PGHOST=localhost PGPORT=5432 PGUSER=$(whoami)` by default, override with env), `createdb`/`dropdb` permission, `education-cloud/node_modules` installed. `run.sh` creates a unique throwaway DB `taccounts_edu_verify_leave_<pid>_<ts>`, applies `prisma migrate deploy`, runs `scripts/check.ts`, and always drops the DB via `trap ... EXIT`.

Exit code: `0` = PASS (property held in every case), `1` = FAIL (violations listed), `2` = crash (e.g. DB unreachable).

## Evidence

Each run writes JSON (cases, bounds, violations, verdict, covered git commit, timestamp) to:

- `/tmp/education-formal-verify/leave-quota-<timestamp>.json` and `/tmp/education-formal-verify/leave-quota-latest.json`

Evidence survives DB teardown. It is not committed to git.

## Reading results — real bug vs. modeling error

- `WRONG_DECISION` = service allow/reject differs from `used(d) < quota` in period containing `d`.
- `OVER_QUOTA_AFTER_ALLOW` = service accepted a leave and the period containing `d` now has more leaves than `quota`.
- `UNEXPECTED_ERROR` = service threw a non-quota error (investigate as crash, not quota logic).
- First check the counterexample fields (`plan`, `quota`, `existingLeaves`, `targetDate`, `usedInTargetPeriod`): reproduce it with the same dates against a scratch DB or the service directly. If the code's documented period contract changed intentionally (e.g. quota now means *current* month rather than the leave's month), update the independent model in `scripts/check.ts` — never weaken the property silently. Otherwise it is a real bug: report it, do not change product code unless asked.

## Known findings at sync commit `d36223f` (current code FAILS, 11 violations)

`recordAttendance` computes the quota period with `attendancePeriodRange(enrollment, new Date())` — wall-clock today — instead of the period containing `sessionDate`. For `MONTHLY` enrollments, any leave dated in a month other than the current month is checked against the current month's used leaves:

- **Wrongly rejected:** quota 1, existing LEAVE `2026-12-07` (current month), new LEAVE `2026-11-20` → rejected「已達上限（已用 1 次）」even though November has 0 leaves. Same for target in next month `2027-01-20`. (Also seen with quota 2.)
- **Over quota allowed:** quota 1, existing LEAVE `2026-11-10` (previous month), new LEAVE `2026-11-20` → accepted, November now has 2 leaves > quota 1.
- `PER_TERM` / `PER_LESSON` pass (their period ignores `now`).
- Expected fix direction (not applied): pass the session's date (`sessionDate`) as the reference date to `attendancePeriodRange` when enforcing the quota.

## Proof that the check can fail

Verified on a scratch edit (reverted afterwards): with `attendancePeriodRange(enrollment, sessionDate)` the run is PASS (207/207); changing `usedLeaves >= maxLeaves` to `usedLeaves > maxLeaves` on top of it yields FAIL with 49 violations; reverting to the current code yields the original 11 violations above.
