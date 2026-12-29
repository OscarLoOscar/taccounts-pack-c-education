import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { dropbox, DropboxError } from "@/lib/dropbox";
import {
  canWriteCompanyDocs,
  companyDocsPath,
  companyForSession,
  safeRelPath,
} from "@/lib/company-docs";
import { exceedsBodyLimit, isSameOriginRequest } from "@/server/security";

const MAX_BODY_BYTES = 8 * 1024;

function validName(name: string): boolean {
  return name.length > 0 && !/[\/\\]/.test(name) && name !== "." && name !== "..";
}

async function requireWriter(req: NextRequest) {
  const session = await auth();
  if (!session?.user) {
    return { error: NextResponse.json({ error: "unauthorized" }, { status: 401 }) } as const;
  }
  const ctxCompany = await companyForSession(session);
  if (!ctxCompany) {
    return { error: NextResponse.json({ error: "no active company" }, { status: 403 }) } as const;
  }
  if (!canWriteCompanyDocs(ctxCompany.role)) {
    return { error: NextResponse.json({ error: "forbidden" }, { status: 403 }) } as const;
  }
  return { ctxCompany } as const;
}

// 新增資料夾
export async function POST(req: NextRequest) {
  if (!isSameOriginRequest(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (exceedsBodyLimit(req, MAX_BODY_BYTES)) {
    return NextResponse.json({ error: "request too large" }, { status: 413 });
  }
  const g = await requireWriter(req);
  if ("error" in g) return g.error;
  const { ctxCompany } = g;
  const body = await req.json().catch(() => null);
  const parent = safeRelPath(String(body?.path ?? ""));
  if (parent === null) return NextResponse.json({ error: "invalid path" }, { status: 400 });
  const name = String(body?.name ?? "").trim();
  if (!validName(name)) return NextResponse.json({ error: "資料夾名稱無效" }, { status: 400 });
  try {
    await dropbox.rpc("files/create_folder_v2", {
      path: dropbox.toDbxPath(companyDocsPath(ctxCompany.companyCode, parent ? parent + "/" + name : name)),
      autorename: false,
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof DropboxError) return NextResponse.json({ error: e.message }, { status: e.status });
    return NextResponse.json({ error: "Dropbox 操作失敗" }, { status: 500 });
  }
}

// 改名資料夾
export async function PATCH(req: NextRequest) {
  if (!isSameOriginRequest(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (exceedsBodyLimit(req, MAX_BODY_BYTES)) {
    return NextResponse.json({ error: "request too large" }, { status: 413 });
  }
  const g = await requireWriter(req);
  if ("error" in g) return g.error;
  const { ctxCompany } = g;
  const body = await req.json().catch(() => null);
  const rel = safeRelPath(String(body?.path ?? ""));
  if (!rel) return NextResponse.json({ error: "invalid path" }, { status: 400 });
  const newName = String(body?.newName ?? "").trim();
  if (!validName(newName)) return NextResponse.json({ error: "資料夾名稱無效" }, { status: 400 });
  const from = dropbox.toDbxPath(companyDocsPath(ctxCompany.companyCode, rel));
  const segs = rel.split("/").filter(Boolean);
  segs[segs.length - 1] = newName;
  const to = dropbox.toDbxPath(companyDocsPath(ctxCompany.companyCode, segs.join("/")));
  try {
    await dropbox.rpc("files/move_v2", { from_path: from, to_path: to, autorename: false });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof DropboxError) return NextResponse.json({ error: e.message }, { status: e.status });
    return NextResponse.json({ error: "Dropbox 操作失敗" }, { status: 500 });
  }
}

// 刪除資料夾（Dropbox delete_v2 自動遞迴刪除）
export async function DELETE(req: NextRequest) {
  if (!isSameOriginRequest(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const g = await requireWriter(req);
  if ("error" in g) return g.error;
  const { ctxCompany } = g;
  const url = new URL(req.url);
  const rel = safeRelPath(url.searchParams.get("path") || "");
  if (!rel) return NextResponse.json({ error: "根目錄不可刪除" }, { status: 400 });
  const dbxPath = dropbox.toDbxPath(companyDocsPath(ctxCompany.companyCode, rel));
  try {
    await dropbox.rpc("files/delete_v2", { path: dbxPath });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof DropboxError) return NextResponse.json({ error: e.message }, { status: e.status });
    return NextResponse.json({ error: "Dropbox 操作失敗" }, { status: 500 });
  }
}
