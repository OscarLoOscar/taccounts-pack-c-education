/**
 * 每日 cron：逾期／過期學費自動催繳（學生＋家長）
 *   POST /api/cron/education-tuition
 * 認證：CRON_SECRET 有設定 → 必須帶 Authorization: Bearer <CRON_SECRET>
 *       未設定 → 開發模式允許呼叫並寫 warning log
 * Body（選填 JSON）：{ "asOf": "YYYY-MM-DD", "companyCode": "ABC" }
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/server/db";
import { getClientIp, timingSafeEqualString } from "@/server/security";
import { EducationError, generateOverdueNotifications } from "@/server/services/education";


function todayString(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (secret) {
    const header = req.headers.get("authorization") ?? "";
    const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
    if (!token || !timingSafeEqualString(token, secret)) {
      return NextResponse.json(
        { code: "UNAUTHORIZED", message: "Cron 認證失敗（Authorization: Bearer <CRON_SECRET>）" },
        { status: 401 },
      );
    }
  } else {
    console.warn(
      "[cron] CRON_SECRET 未設定：/api/cron/education-tuition 未有密鑰保護（只建議開發環境）",
    );
  }

  const body = await req.json().catch(() => ({}));
  const asOfRaw = typeof body?.asOf === "string" && body.asOf.trim() ? body.asOf.trim() : null;
  if (asOfRaw && !/^\d{4}-\d{2}-\d{2}$/.test(asOfRaw)) {
    return NextResponse.json(
      { code: "VALIDATION", message: "asOf 格式應為 YYYY-MM-DD" },
      { status: 400 },
    );
  }
  const asOf = asOfRaw ?? todayString();
  const companyCode =
    typeof body?.companyCode === "string" && body.companyCode.trim()
      ? body.companyCode.trim().toUpperCase()
      : null;

  const companies = await prisma.company.findMany({
    where: companyCode ? { code: companyCode } : {},
    select: { id: true, name: true, code: true, subscriptionStatus: true },
    orderBy: { createdAt: "asc" },
  });
  if (companyCode && companies.length === 0) {
    return NextResponse.json({ code: "NOT_FOUND", message: "找不到公司代碼" }, { status: 404 });
  }

  const ip = getClientIp(req);
  const results: Array<{
    companyId: string;
    companyName: string;
    companyCode: string;
    summary: Awaited<ReturnType<typeof generateOverdueNotifications>>["summary"];
    error?: string;
  }> = [];
  const totals = { checked: 0, queued: 0, sent: 0, failed: 0, skipped: 0, deduped: 0, noEmail: 0 };

  for (const company of companies) {
    try {
      const res = await generateOverdueNotifications({
        companyId: company.id,
        asOf,
        ip,
      });
      results.push({
        companyId: company.id,
        companyName: company.name,
        companyCode: company.code,
        summary: res.summary,
      });
      totals.checked += res.summary.checked;
      totals.queued += res.summary.queued;
      totals.sent += res.summary.sent;
      totals.failed += res.summary.failed;
      totals.skipped += res.summary.skipped;
      totals.deduped += res.summary.deduped;
      totals.noEmail += res.summary.noEmail;
    } catch (e) {
      if (e instanceof EducationError) {
        results.push({
          companyId: company.id,
          companyName: company.name,
          companyCode: company.code,
          summary: { asOf, checked: 0, queued: 0, sent: 0, failed: 0, skipped: 0, deduped: 0, noEmail: 0 },
          error: e.message,
        });
      } else {
        console.error("[cron] education-tuition 失敗", company.id, e);
        results.push({
          companyId: company.id,
          companyName: company.name,
          companyCode: company.code,
          summary: { asOf, checked: 0, queued: 0, sent: 0, failed: 0, skipped: 0, deduped: 0, noEmail: 0 },
          error: "內部錯誤",
        });
      }
    }
  }

  return NextResponse.json({
    ok: true,
    asOf,
    companies: results,
    totals,
  });
}
