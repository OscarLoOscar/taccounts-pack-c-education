/**
 * 讀取收據原圖／原檔（GET /api/education/receipts/[id]/file）
 *  - 必須登入 + 屬於 active company（租戶隔離）
 *  - ?download=1 強制下載，否則 inline 預覽（Content-Type 白名單）
 */
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { companyForSession } from "@/lib/company-docs";
import { EducationError, getTuitionReceiptFile } from "@/server/services/education";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ code: "UNAUTHORIZED", message: "請先登入" }, { status: 401 });
  }
  const company = await companyForSession(session);
  if (!company) {
    return NextResponse.json(
      { code: "FORBIDDEN", message: "尚未選擇公司或已唔係公司成員" },
      { status: 403 },
    );
  }
  const { id } = await ctx.params;
  if (!id || id.length > 100) {
    return NextResponse.json({ code: "INVALID_INPUT", message: "收據編號無效" }, { status: 400 });
  }
  try {
    const file = await getTuitionReceiptFile({ companyId: company.companyId, receiptId: id });
    const disposition = req.nextUrl.searchParams.get("download") === "1" ? "attachment" : "inline";
    return new NextResponse(new Uint8Array(file.content), {
      status: 200,
      headers: {
        "Content-Type": file.mimeType,
        "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
        "Content-Length": String(file.content.length),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    if (e instanceof EducationError) {
      const status = e.code === "NOT_FOUND" ? 404 : e.code === "FORBIDDEN" ? 403 : 400;
      return NextResponse.json({ code: e.code, message: e.message }, { status });
    }
    console.error("[receipts/file] failed:", e);
    return NextResponse.json({ code: "INTERNAL", message: "讀取收據檔案失敗" }, { status: 500 });
  }
}
