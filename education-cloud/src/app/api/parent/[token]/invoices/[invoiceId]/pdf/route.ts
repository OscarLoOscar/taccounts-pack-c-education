/**
 * 家長 Portal API：下載／預覽連結學生嘅學費單 PDF
 * 認證：tokenised parent link；只限該 guardian 連結學生嘅學費單
 */
import { connection, NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { rateLimit } from "@/server/rate-limit";
import { getClientIp } from "@/server/security";
import { EducationError, getParentInvoicePdf } from "@/server/services/education";

export const instant = false;

const NO_STORE = { "cache-control": "no-store" };

export async function GET(
  req: NextRequest,
  routeCtx: { params: Promise<{ token: string; invoiceId: string }> },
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
    const { token, invoiceId } = await routeCtx.params;
    const pdf = await getParentInvoicePdf({ token, invoiceId: decodeURIComponent(invoiceId) });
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
      return NextResponse.json(
        { error: status === 404 ? "找不到學費單" : e.message },
        { status, headers: NO_STORE },
      );
    }
    return NextResponse.json({ error: "無法生成學費單 PDF" }, { status: 500, headers: NO_STORE });
  }
}
