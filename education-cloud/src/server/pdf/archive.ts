/**
 * PDF 歸檔：Dropbox companies/<companyCode>/exports/<category>/<filename>.pdf
 *  - Dropbox 未設定或上載失敗：唔會令主流程失敗，回傳 pdfPath:null（mode: "none"）
 *  - 如設定 LOCAL_EXPORTS_DIR，會寫入本機資料夾作 fallback
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dropbox, isDropboxConfigured } from "@/lib/dropbox";

export type ArchiveCategory =
  | "quotes"
  | "invoices"
  | "receipts"
  | "statements"
  | "reports";

export type ArchiveResult = {
  /** 已儲存位置（Dropbox 路徑或本機路徑）；未能歸檔時為 null */
  pdfPath: string | null;
  dropboxPath: string | null;
  localPath: string | null;
  mode: "dropbox" | "local" | "none";
};

export function sha256Buffer(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

export function safeFilename(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 120);
  return cleaned || "document";
}

export async function archivePdf(input: {
  companyCode: string;
  category: ArchiveCategory;
  filename: string;
  buffer: Buffer;
}): Promise<ArchiveResult> {
  const filename = safeFilename(input.filename).endsWith(".pdf")
    ? safeFilename(input.filename)
    : `${safeFilename(input.filename)}.pdf`;
  const companyCode = input.companyCode.replace(/[^A-Za-z0-9_-]/g, "_") || "company";
  const dbxPath = `/companies/${companyCode}/exports/${input.category}/${filename}`;

  if (isDropboxConfigured()) {
    try {
      await dropbox.uploadFile(dbxPath, input.buffer);
      return { pdfPath: dbxPath, dropboxPath: dbxPath, localPath: null, mode: "dropbox" };
    } catch (e) {
      console.error("[pdf] Dropbox upload failed, falling back:", e);
    }
  }

  const localRoot = process.env.LOCAL_EXPORTS_DIR;
  if (localRoot) {
    try {
      const localPath = path.join(localRoot, companyCode, "exports", input.category, filename);
      fs.mkdirSync(path.dirname(localPath), { recursive: true });
      fs.writeFileSync(localPath, input.buffer);
      return { pdfPath: localPath, dropboxPath: null, localPath, mode: "local" };
    } catch (e) {
      console.error("[pdf] local export fallback failed:", e);
    }
  }

  return { pdfPath: null, dropboxPath: null, localPath: null, mode: "none" };
}
