"use client";

import type { ReactNode } from "react";

export const inputClass =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100";

export const cardClass = "rounded-xl border border-slate-200 bg-white p-4 space-y-3";

export const tdClass = "px-4 py-2 align-top";
export const thClass = "px-4 py-2.5 text-left font-medium text-slate-500";

export function Field({
  label,
  children,
  className = "",
  hint,
}: {
  label: string;
  children: ReactNode;
  className?: string;
  hint?: string;
}) {
  return (
    <label className={`block space-y-1 ${className}`}>
      <span className="text-xs font-medium text-slate-600">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-slate-400">{hint}</span>}
    </label>
  );
}

/** 空白字串 → null（後端 nullable 欄位用） */
export function toNullable(value: string): string | null {
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/** 將後端 base64 PDF 轉成 Blob */
export function pdfBlobFromBase64(pdfBase64: string): Blob {
  const binary = atob(pdfBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: "application/pdf" });
}

/** 將後端 base64 PDF 轉成瀏覽器下載 */
export function downloadBase64Pdf(filename: string, pdfBase64: string): void {
  const url = URL.createObjectURL(pdfBlobFromBase64(pdfBase64));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const PLAN_LABEL: Record<string, string> = {
  PER_LESSON: "📚 按堂收費",
  MONTHLY: "🗓️ 月費",
  PER_TERM: "🎒 學期收費",
};

export const DISCOUNT_LABEL: Record<string, string> = {
  NONE: "冇折扣",
  PERCENT: "百分比折扣（%）",
  FIXED: "定額折扣（$）",
};

export const WEEKDAY_LABEL = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];

export const ATTENDANCE_LABEL: Record<string, string> = {
  PRESENT: "✅ 出席",
  ABSENT: "❌ 缺席",
  LATE: "⏰ 遲到",
  LEAVE: "📝 請假",
  MAKEUP: "🔁 補堂",
};

export const INVOICE_STATUS_LABEL: Record<string, string> = {
  ISSUED: "📤 已發出",
  PAID: "✅ 已付清",
  PARTIAL: "🟡 部分付款",
  VOID: "🚫 已作廢",
};

export const INVOICE_STATUS_CLASS: Record<string, string> = {
  ISSUED: "border-blue-200 bg-blue-50 text-blue-700",
  PAID: "border-green-200 bg-green-50 text-green-700",
  PARTIAL: "border-amber-200 bg-amber-50 text-amber-700",
  VOID: "border-slate-200 bg-slate-100 text-slate-500",
};

export const RECEIPT_STATUS_LABEL: Record<string, string> = {
  PENDING: "🟡 待確認",
  NEEDS_REVIEW: "🔍 需人手核對",
  CONFIRMED: "✅ 已確認入帳",
  REJECTED: "❌ 已拒絕",
};

export const RECEIPT_STATUS_CLASS: Record<string, string> = {
  PENDING: "border-amber-200 bg-amber-50 text-amber-700",
  NEEDS_REVIEW: "border-orange-200 bg-orange-50 text-orange-700",
  CONFIRMED: "border-green-200 bg-green-50 text-green-700",
  REJECTED: "border-slate-200 bg-slate-100 text-slate-500",
};

export const STUDENT_STATUS_LABEL: Record<string, string> = {
  active: "🟢 在讀",
  inactive: "⏸️ 停用",
  graduated: "🎓 已畢業",
};

export const STUDENT_STATUS_CLASS: Record<string, string> = {
  active: "border-green-200 bg-green-50 text-green-700",
  inactive: "border-slate-200 bg-slate-100 text-slate-500",
  graduated: "border-indigo-200 bg-indigo-50 text-indigo-700",
};

export const ACTIVE_STATUS_LABEL: Record<string, string> = {
  active: "🟢 生效中",
  inactive: "⏸️ 已停用",
};

export const ACTIVE_STATUS_CLASS: Record<string, string> = {
  active: "border-green-200 bg-green-50 text-green-700",
  inactive: "border-slate-200 bg-slate-100 text-slate-500",
};

export function activeStatusLabel(status: string | null | undefined): string {
  if (!status) return ACTIVE_STATUS_LABEL.active;
  return ACTIVE_STATUS_LABEL[status] ?? status;
}

export function activeStatusClass(status: string | null | undefined): string {
  return ACTIVE_STATUS_CLASS[status ?? "active"] ?? ACTIVE_STATUS_CLASS.inactive;
}

export const ENROLLMENT_STATUS_LABEL: Record<string, string> = {
  ACTIVE: "🟢 生效中",
  PAUSED: "⏸️ 暫停",
  COMPLETED: "🏁 已完成",
  CANCELLED: "🚫 已取消",
};

export const MAKEUP_STATUS_LABEL: Record<string, string> = {
  scheduled: "📅 已排期",
  completed: "✅ 已完成",
  cancelled: "❌ 已取消",
};

export const DOC_TYPE_LABEL: Record<string, string> = {
  QUOTE: "📄 報價單",
  INVOICE: "🧾 發票",
  RECEIPT: "💵 收據",
  STATEMENT: "📊 月結對帳單",
};

export const DOC_STATUS_LABEL: Record<string, string> = {
  DRAFT: "📝 草稿",
  ISSUED: "📤 已發出",
  ACCEPTED: "✅ 已接受",
  PAID: "💰 已付款",
  VOID: "🚫 已作廢",
};

export const DOC_STATUS_CLASS: Record<string, string> = {
  DRAFT: "border-slate-200 bg-slate-100 text-slate-600",
  ISSUED: "border-blue-200 bg-blue-50 text-blue-700",
  ACCEPTED: "border-indigo-200 bg-indigo-50 text-indigo-700",
  PAID: "border-green-200 bg-green-50 text-green-700",
  VOID: "border-red-200 bg-red-50 text-red-600",
};

export function StatusBadge({ label, className }: { label: string; className: string }) {
  return (
    <span className={`inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${className}`}>
      {label}
    </span>
  );
}

export function ErrorNote({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
      ⚠️ {message}
    </p>
  );
}

export function SuccessNote({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="status" className="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-700">
      {message}
    </p>
  );
}
