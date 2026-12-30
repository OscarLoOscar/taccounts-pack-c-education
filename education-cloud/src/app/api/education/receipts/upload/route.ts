/**
 * 上載收據相片／PDF（multipart form-data）→ 建立 TuitionReceipt（自動配對學費單）
 *
 * 欄位：
 *  - file（必填）：jpg / png / webp / pdf，≤ 8MB
 *  - amount、payer（或 payerName）、paymentDate、bankRef、student（或 studentName）、
 *    invoice（或 invoiceDocNo）、reason、rawText（全部選填）
 *
 * 安全：登入 + 公司成員（可寫角色）＋同源檢查 + 限流 + body／檔案大小上限 + MIME 白名單。
 * 註：OCR 唔喺呢度做（由 bot／人手提供欄位）；相同 SHA-256 重複上載會回傳現有收據。
 */
import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { canWriteCompanyDocs, companyForSession } from "@/lib/company-docs";
import { exceedsBodyLimit, getClientIp, isSameOriginRequest } from "@/server/security";
import { rateLimit } from "@/server/rate-limit";
import {
  EducationError,
  createTuitionReceipt,
  type CreateTuitionReceiptInput,
} from "@/server/services/education";

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_MULTIPART_BYTES = 9 * 1024 * 1024;
const MAX_ATTEMPTS = 60;
const WINDOW_SEC = 15 * 60;

const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);
const EXT_MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
};

function resolveMime(file: File): string | null {
  const declared = (file.type || "").toLowerCase().trim();
  if (ALLOWED_MIME.has(declared)) return declared;
  const name = (file.name || "").toLowerCase();
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot) : "";
  return EXT_MIME[ext] ?? null;
}

function sanitizeFilename(name: string): string {
  const cleaned = (name || "receipt").replace(/[/\\\0\r\n]/g, "_").replace(/^\.+/, "_").trim();
  return (cleaned || "receipt").slice(0, 200);
}

function field(form: FormData, ...names: string[]): string | null {
  for (const name of names) {
    const v = form.get(name);
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

function errorResponse(code: string, message: string, status: number) {
  return NextResponse.json({ code, message }, { status });
}

export async function POST(req: NextRequest) {
  if (!isSameOriginRequest(req)) {
    return errorResponse("CSRF", "來源驗證失敗", 403);
  }
  if (exceedsBodyLimit(req, MAX_MULTIPART_BYTES)) {
    return errorResponse("PAYLOAD_TOO_LARGE", "檔案太大（上限 8MB）", 413);
  }
  const session = await auth();
  if (!session?.user) {
    return errorResponse("UNAUTHORIZED", "請先登入", 401);
  }
  const company = await companyForSession(session);
  if (!company) {
    return errorResponse("FORBIDDEN", "尚未選擇公司或已唔係公司成員", 403);
  }
  if (!canWriteCompanyDocs(company.role)) {
    return errorResponse("FORBIDDEN", "你嘅角色只可以檢視，唔可以上載收據", 403);
  }
  const ip = getClientIp(req);
  const limit = await rateLimit(`receipt-upload:${company.userId}`, MAX_ATTEMPTS, WINDOW_SEC);
  if (!limit.ok) {
    return errorResponse("RATE_LIMITED", "上載太頻密，請稍後再試", 429);
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return errorResponse("INVALID_INPUT", "表單格式錯誤", 400);
  }
  const fileEntry = form.get("file");
  if (!fileEntry || typeof fileEntry === "string") {
    return errorResponse("INVALID_INPUT", "請選擇收據相片或 PDF 檔案", 400);
  }
  const file = fileEntry as File;
  if (file.size <= 0) {
    return errorResponse("INVALID_INPUT", "檔案係空嘅", 400);
  }
  if (file.size > MAX_FILE_BYTES) {
    return errorResponse("PAYLOAD_TOO_LARGE", "檔案太大（上限 8MB）", 413);
  }
  const mime = resolveMime(file);
  if (!mime) {
    return errorResponse("INVALID_INPUT", "只支援 JPG／PNG／WEBP／PDF 檔案", 400);
  }

  const amount = field(form, "amount");
  const payerName = field(form, "payer", "payerName");
  const paymentDate = field(form, "paymentDate");
  const bankRef = field(form, "bankRef");
  const studentName = field(form, "student", "studentName");
  const invoiceDocNo = field(form, "invoice", "invoiceDocNo");
  const reason = field(form, "reason");
  const rawText = field(form, "rawText");
  const bankAccount = field(form, "bankAccountCode");

  if (paymentDate && !/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) {
    return errorResponse("INVALID_INPUT", "付款日期格式應為 YYYY-MM-DD", 400);
  }
  if (amount && !/^\d{1,13}(\.\d{1,2})?$/.test(amount)) {
    return errorResponse("INVALID_INPUT", "金額必須為非負數字（最多 2 位小數）", 400);
  }
  if (bankAccount && bankAccount !== "1101" && bankAccount !== "1102") {
    return errorResponse("INVALID_INPUT", "入帳戶口只可以係 1101（現金）或 1102（銀行）", 400);
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const filename = sanitizeFilename(file.name || `receipt-${Date.now()}`);
  const uploadedAt = new Date().toISOString();
  const fields = {
    amount: amount ?? null,
    payerName,
    paymentDate,
    bankRef,
    studentName,
    invoiceDocNo,
    reason,
  };
  const extractedJson = {
    source: "receipt_upload",
    uploadedAt,
    file: { name: filename, mimeType: mime, size: buffer.length, sha256 },
    fields,
    ocr: {
      performed: false,
      note: "未執行 OCR；欄位由表單或 bot 提供（金額／付款人／日期／參考）",
    },
  };
  const matchText =
    rawText ??
    [invoiceDocNo, bankRef, studentName, payerName, reason].filter(Boolean).join(" ") ??
    "";

  try {
    const input: CreateTuitionReceiptInput = {
      companyId: company.companyId,
      userId: company.userId,
      invoiceDocNo: invoiceDocNo ?? null,
      amount: amount ?? "0",
      paymentDate: paymentDate ?? null,
      payerName,
      studentName,
      bankRef,
      rawText: matchText || null,
      sourceFilename: filename,
      sourceSha256: sha256,
      sourceMimeType: mime,
      sourceContent: buffer,
      extractedJson,
      ip,
    };
    const result = await createTuitionReceipt(input);
    return NextResponse.json({
      ok: true,
      duplicate: result.duplicate,
      receipt: result.receipt,
      message: result.duplicate
        ? "相同內容嘅收據之前已經上載過"
        : `已上載收據（${result.receipt.status}）${
            result.receipt.invoiceDocNo ? `，配對學費單 ${result.receipt.invoiceDocNo}` : ""
          }`,
      ...(bankAccount ? { bankAccountCode: bankAccount } : {}),
    });
  } catch (e) {
    if (e instanceof EducationError) {
      const status =
        e.code === "NOT_FOUND"
          ? 404
          : e.code === "FORBIDDEN"
            ? 403
            : e.code === "CONFLICT" || e.code === "INVALID_STATUS"
              ? 409
              : 400;
      return errorResponse(e.code, e.message, status);
    }
    console.error("[receipts/upload] failed:", e);
    return errorResponse("INTERNAL", "上載收據失敗，請稍後再試", 500);
  }
}
