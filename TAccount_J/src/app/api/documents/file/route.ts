import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { dropbox, DropboxError } from "@/lib/dropbox";
import {
  canWriteCompanyDocs,
  companyDocsPath,
  companyForSession,
  safeFileName,
  safeRelPath,
} from "@/lib/company-docs";
import { exceedsBodyLimit, isSameOriginRequest } from "@/server/security";

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const MAX_MULTIPART_BYTES = 25 * 1024 * 1024;

const MIME: Record<string, string> = {
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pdf": "application/pdf",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
};

function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i).toLowerCase() : "";
}

// 下載
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const ctxCompany = await companyForSession(session);
  if (!ctxCompany) return NextResponse.json({ error: "no active company" }, { status: 403 });

  const rel = safeRelPath(req.nextUrl.searchParams.get("path") || "");
  if (!rel) return NextResponse.json({ error: "invalid path" }, { status: 400 });
  const dbxPath = dropbox.toDbxPath(companyDocsPath(ctxCompany.companyCode, rel));
  const name = rel.split("/").filter(Boolean).pop() || "file";

  const res = await dropbox.content("files/download", { path: dbxPath });
  if (!res.ok) {
    const t = await res.text();
    const status = t.includes("not_found") ? 404 : 500;
    return NextResponse.json({ error: t.includes("not_found") ? "找不到檔案" : "下載失敗" }, { status });
  }
  const buf = Buffer.from(await res.arrayBuffer());
  return new NextResponse(buf, {
    headers: {
      "Content-Type": MIME[extOf(name)] ?? "application/octet-stream",
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
      "Cache-Control": "private, max-age=300",
    },
  });
}

// 刪除檔案
export async function DELETE(req: NextRequest) {
  if (!isSameOriginRequest(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const ctxCompany = await companyForSession(session);
  if (!ctxCompany) return NextResponse.json({ error: "no active company" }, { status: 403 });
  if (!canWriteCompanyDocs(ctxCompany.role)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const rel = safeRelPath(req.nextUrl.searchParams.get("path") || "");
  if (!rel) return NextResponse.json({ error: "invalid path" }, { status: 400 });
  try {
    await dropbox.rpc("files/delete_v2", { path: dropbox.toDbxPath(companyDocsPath(ctxCompany.companyCode, rel)) });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof DropboxError) return NextResponse.json({ error: e.message }, { status: e.status });
    return NextResponse.json({ error: "Dropbox 操作失敗" }, { status: 500 });
  }
}

// 上傳
export async function POST(req: NextRequest) {
  if (!isSameOriginRequest(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const ctxCompany = await companyForSession(session);
  if (!ctxCompany) return NextResponse.json({ error: "no active company" }, { status: 403 });
  if (!canWriteCompanyDocs(ctxCompany.role)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  if (exceedsBodyLimit(req, MAX_MULTIPART_BYTES)) {
    return NextResponse.json({ error: "檔案太大（上限 20MB）" }, { status: 413 });
  }

  const form = await req.formData().catch(() => null);
  const f = form?.get("file");
  if (!f || typeof f === "string") return NextResponse.json({ error: "沒有檔案" }, { status: 400 });
  const file = f as File;
  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json({ error: "檔案太大（上限 20MB）" }, { status: 413 });
  }
  const parent = safeRelPath(String(form?.get("path") ?? ""));
  if (parent === null) return NextResponse.json({ error: "invalid path" }, { status: 400 });
  const name = safeFileName(file.name || "unnamed");
  const dbxPath = dropbox.toDbxPath(companyDocsPath(ctxCompany.companyCode, parent ? parent + "/" + name : name));

  const buf = Buffer.from(await file.arrayBuffer());
  const res = await dropbox.content(
    "files/upload",
    { path: dbxPath, mode: "add", autorename: false, mute: false },
    new Uint8Array(buf),
  );
  if (!res.ok) {
    const t = await res.text();
    const status = t.includes("not_found") ? 404 : t.includes("conflict") ? 409 : 500;
    const msg = t.includes("conflict") ? "同名檔案已存在" : t.includes("not_found") ? "資料夾不存在" : "上傳失敗";
    return NextResponse.json({ error: msg }, { status });
  }
  return NextResponse.json({ ok: true });
}
