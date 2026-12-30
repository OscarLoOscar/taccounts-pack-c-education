/**
 * 家長 Portal API：按日期範圍查已確認收據（只限 token 對應 guardian 嘅連結學生）
 * 認證：tokenised parent link（DB 只存 token SHA-256）
 */
import { connection, NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { rateLimit } from "@/server/rate-limit";
import { getClientIp } from "@/server/security";
import { EducationError, getParentReceipts } from "@/server/services/education";

export const instant = false;

const NO_STORE = { "cache-control": "no-store" };

export async function GET(
  req: NextRequest,
  routeCtx: { params: Promise<{ token: string }> },
) {
  await connection();
  try {
    const ip = getClientIp(req);
    const limit = await rateLimit(`parent-receipts:${ip}`, 120, 60);
    if (!limit.ok) {
      return NextResponse.json(
        { error: "請求太頻繁，請稍後再試" },
        { status: 429, headers: { ...NO_STORE, "retry-after": String(limit.retryAfterSec ?? 60) } },
      );
    }
    const { token } = await routeCtx.params;
    const from = req.nextUrl.searchParams.get("from");
    const to = req.nextUrl.searchParams.get("to");
    const data = await getParentReceipts({ token, from, to });
    return NextResponse.json(data, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof EducationError) {
      const status = e.code === "NOT_FOUND" ? 404 : e.code === "FORBIDDEN" ? 403 : 400;
      return NextResponse.json({ error: e.message }, { status, headers: NO_STORE });
    }
    return NextResponse.json({ error: "無法讀取收據" }, { status: 500, headers: NO_STORE });
  }
}
