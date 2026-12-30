/**
 * 家長 Portal API：下載家長月結對帳單 PDF（?period=YYYY-MM）
 * 認證：tokenised parent link；只限 token 對應 guardian 嘅付款人帳戶
 */
import { connection, NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { rateLimit } from "@/server/rate-limit";
import { getClientIp } from "@/server/security";
import { EducationError, getParentStatementPdf } from "@/server/services/education";

export const instant = false;

const NO_STORE = { "cache-control": "no-store" };
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export async function GET(
  req: NextRequest,
  routeCtx: { params: Promise<{ token: string }> },
) {
  await connection();
  try {
    const ip = getClientIp(req);
    const limit = await rateLimit(`parent-pdf:${ip}`, 60, 60);
    if (!limit.ok) {
      return NextResponse.json(
        { error: "請求太頻繁，請稍後再試" },
        { status: 429, headers: { ...NO_STORE, "retry-after": String(limit.retryAfterSec ?? 60) } },
      );
    }
    const { token } = await routeCtx.params;
    const period = req.nextUrl.searchParams.get("period") ?? "";
    if (!PERIOD_RE.test(period)) {
      return NextResponse.json(
        { error: "期間格式應為 YYYY-MM" },
        { status: 400, headers: NO_STORE },
      );
    }
    const pdf = await getParentStatementPdf({ token, period });
    return new NextResponse(new Uint8Array(pdf.buffer), {
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `inline; filename="${pdf.filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
        "content-length": String(pdf.buffer.length),
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof EducationError) {
      const status = e.code === "NOT_FOUND" ? 404 : e.code === "FORBIDDEN" ? 403 : 400;
      return NextResponse.json({ error: e.message }, { status, headers: NO_STORE });
    }
    return NextResponse.json({ error: "無法生成對帳單 PDF" }, { status: 500, headers: NO_STORE });
  }
}
