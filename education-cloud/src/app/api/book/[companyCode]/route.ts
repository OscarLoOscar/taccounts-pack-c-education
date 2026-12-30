/**
 * 公開網上預約 API（不須登入）：POST /api/book/[companyCode]
 *  - 同源檢查 + IP 限流 + body 大小限制
 *  - 只可以建立該公司（companyCode）嘅 WEB 預約（狀態 PENDING）
 */
import { NextRequest, NextResponse } from "next/server";
import { exceedsBodyLimit, getClientIp, isSameOriginRequest } from "@/server/security";
import { rateLimit } from "@/server/rate-limit";
import { EducationError } from "@/server/services/education";
import { createPublicBooking } from "@/server/services/education-booking";


const MAX_ATTEMPTS = 20;
const WINDOW_SEC = 15 * 60;

function errorResponse(code: string, message: string, status: number) {
  return NextResponse.json({ code, message }, { status });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ companyCode: string }> },
) {
  if (!isSameOriginRequest(req)) {
    return errorResponse("CSRF", "來源驗證失敗", 403);
  }
  if (exceedsBodyLimit(req, 16 * 1024)) {
    return errorResponse("PAYLOAD_TOO_LARGE", "請求內容過大", 413);
  }
  const ip = getClientIp(req);
  const limit = await rateLimit(`public-booking:${ip}`, MAX_ATTEMPTS, WINDOW_SEC);
  if (!limit.ok) {
    return errorResponse("RATE_LIMITED", "預約次數過多，請稍後再試", 429);
  }

  const { companyCode } = await context.params;
  if (!companyCode || !/^[A-Za-z0-9]{2,10}$/.test(companyCode)) {
    return errorResponse("NOT_FOUND", "找不到中心代碼", 404);
  }
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return errorResponse("VALIDATION", "請求內容格式錯誤", 400);
  }
  const text = (key: string, max: number): string | null => {
    const v = (body as Record<string, unknown>)[key];
    if (typeof v !== "string") return null;
    const trimmed = v.trim();
    if (!trimmed) return null;
    if (trimmed.length > max) throw new EducationError("VALIDATION", `輸入內容太長（最多 ${max} 字）`);
    return trimmed;
  };

  try {
    const result = await createPublicBooking({
      companyCode,
      studentName: text("studentName", 80) ?? "",
      phone: text("phone", 40) ?? "",
      email: text("email", 254),
      courseId: text("courseId", 60),
      preferredDate: text("preferredDate", 10),
      preferredTime: text("preferredTime", 5),
      notes: text("notes", 500),
      ip,
    });
    return NextResponse.json({ ok: true, booking: result.booking, company: result.company });
  } catch (e) {
    if (e instanceof EducationError) {
      const status =
        e.code === "NOT_FOUND" ? 404 : e.code === "CONFLICT" ? 409 : 400;
      return errorResponse(e.code, e.message, status);
    }
    console.error("[book] 建立預約失敗", e);
    return errorResponse("INTERNAL", "系統繁忙，請稍後再試", 500);
  }
}
