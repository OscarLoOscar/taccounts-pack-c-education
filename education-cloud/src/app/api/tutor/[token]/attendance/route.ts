/**
 * 導師 App API：幫自己任教班別嘅學生點名
 * 認證：tokenised tutor link（DB 只存 token SHA-256）；只限該導師任教班別嘅報讀紀錄
 */
import { connection, NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { rateLimit } from "@/server/rate-limit";
import { exceedsBodyLimit, getClientIp, isSameOriginRequest } from "@/server/security";
import { EducationError, recordTutorAttendance } from "@/server/services/education";

export const instant = false;

const MAX_BODY = 8 * 1024;
const NO_STORE = { "cache-control": "no-store" };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ALLOWED = ["PRESENT", "ABSENT", "LATE", "LEAVE", "MAKEUP"];

function errorStatus(e: unknown): { status: number; message: string } {
  if (e instanceof EducationError) {
    if (e.code === "NOT_FOUND") return { status: 404, message: e.message };
    if (e.code === "FORBIDDEN") return { status: 403, message: e.message };
    if (e.code === "VALIDATION") return { status: 400, message: e.message };
    return { status: 409, message: e.message };
  }
  return { status: 500, message: "導師 App 內部錯誤" };
}

export async function POST(
  req: NextRequest,
  routeCtx: { params: Promise<{ token: string }> },
) {
  await connection();
  try {
    if (!isSameOriginRequest(req)) {
      return NextResponse.json({ error: "跨站請求被拒絕" }, { status: 403, headers: NO_STORE });
    }
    const ip = getClientIp(req);
    const limit = await rateLimit(`tutor-attendance:${ip}`, 60, 60);
    if (!limit.ok) {
      return NextResponse.json(
        { error: "請求太頻繁，請稍後再試" },
        { status: 429, headers: { ...NO_STORE, "retry-after": String(limit.retryAfterSec ?? 60) } },
      );
    }
    if (exceedsBodyLimit(req, MAX_BODY)) {
      return NextResponse.json({ error: "請求 body 過大" }, { status: 413, headers: NO_STORE });
    }
    const { token } = await routeCtx.params;
    let body: Record<string, unknown>;
    try {
      const parsed = await req.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("bad");
      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: "無效 JSON" }, { status: 400, headers: NO_STORE });
    }
    const enrollmentId = typeof body.enrollmentId === "string" ? body.enrollmentId.trim() : "";
    const sessionDate = typeof body.sessionDate === "string" ? body.sessionDate.trim() : "";
    const status = typeof body.status === "string" ? body.status.toUpperCase() : "";
    const remark =
      typeof body.remark === "string" && body.remark.trim()
        ? body.remark.trim().slice(0, 500)
        : null;
    if (!enrollmentId) {
      return NextResponse.json({ error: "請揀學生" }, { status: 400, headers: NO_STORE });
    }
    if (!DATE_RE.test(sessionDate)) {
      return NextResponse.json({ error: "日期格式應為 YYYY-MM-DD" }, { status: 400, headers: NO_STORE });
    }
    if (!ALLOWED.includes(status)) {
      return NextResponse.json({ error: "唔支援嘅出席狀態" }, { status: 400, headers: NO_STORE });
    }
    const result = await recordTutorAttendance({
      token,
      enrollmentId,
      sessionDate,
      status,
      remark,
      ip,
    });
    return NextResponse.json({ ok: true, ...result }, { headers: NO_STORE });
  } catch (e) {
    const mapped = errorStatus(e);
    return NextResponse.json({ error: mapped.message }, { status: mapped.status, headers: NO_STORE });
  }
}
