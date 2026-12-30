"use client";

import { useRef, useState, type FormEvent } from "react";
import { trpc } from "@/lib/trpc/client";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/icons";
import { formatDate, formatDateTime, formatMoney, friendlyError } from "@/lib/display";
import {
  ErrorNote,
  Field,
  INVOICE_STATUS_LABEL,
  RECEIPT_STATUS_CLASS,
  RECEIPT_STATUS_LABEL,
  StatusBadge,
  SuccessNote,
  cardClass,
  downloadBase64Pdf,
  inputClass,
  thClass,
  toNullable,
} from "@/components/education/shared";

function todayString(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

type ReceiptRowData = {
  id: string;
  status: string;
  studentName: string | null;
  guardianName: string | null;
  invoiceDocNo: string | null;
  amount: string;
  paymentDate: string | null;
  payerName: string | null;
  bankRef: string | null;
  matchMethod: string;
  matchConfidence: number;
  sourceFilename: string | null;
  sourceSha256: string | null;
  sourceMimeType?: string | null;
  hasSourceFile?: boolean;
  extractedJson: unknown;
  receiptDocNo: string | null;
  tradeDocumentId: string | null;
  tuitionInvoiceId: string | null;
  createdAt: string;
};

function refundInfoOf(extractedJson: unknown): { reason: string | null; refundedAt: string } | null {
  if (!extractedJson || typeof extractedJson !== "object" || Array.isArray(extractedJson)) return null;
  const refund = (extractedJson as Record<string, unknown>).refund;
  if (!refund || typeof refund !== "object" || Array.isArray(refund)) return null;
  const r = refund as Record<string, unknown>;
  return {
    reason: typeof r.reason === "string" ? r.reason : null,
    refundedAt: typeof r.refundedAt === "string" ? r.refundedAt : "",
  };
}

const MATCH_METHOD_LABEL: Record<string, string> = {
  none: "未配對",
  invoice_number: "🔢 學費單號",
  name_amount: "👤＋💰 姓名同金額",
  amount: "💰 金額",
  name: "👤 姓名",
  fuzzy: "🔍 模糊配對",
  manual: "✋ 人手配對",
};

function ReceiptRow({
  receipt,
  openInvoiceDocNos,
  onChanged,
}: {
  receipt: ReceiptRowData;
  openInvoiceDocNos: string[];
  onChanged: () => Promise<void>;
}) {
  const utils = trpc.useUtils();
  const attachM = trpc.education.receipt.attach.useMutation();
  const confirmM = trpc.education.receipt.confirm.useMutation();
  const rejectM = trpc.education.receipt.reject.useMutation();
  const refundM = trpc.education.receipt.refund.useMutation();
  const [attachDocNo, setAttachDocNo] = useState("");
  const [bank, setBank] = useState<"1102" | "1101">("1102");
  const [busy, setBusy] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [rowSuccess, setRowSuccess] = useState<string | null>(null);

  const locked = receipt.status === "CONFIRMED" || receipt.status === "REJECTED";

  async function run(label: string, fn: () => Promise<string>) {
    setRowError(null);
    setRowSuccess(null);
    setBusy(label);
    try {
      const msg = await fn();
      setRowSuccess(msg);
      await onChanged();
    } catch (err) {
      setRowError(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  async function onAttach() {
    if (!attachDocNo) {
      setRowError("請先揀要配對嘅學費單");
      return;
    }
    await run("attach", async () => {
      const res = await attachM.mutateAsync({ id: receipt.id, invoiceDocNo: attachDocNo });
      return `🔗 已配對學費單 ${res.receipt.invoiceDocNo ?? attachDocNo}，可以確認入帳。`;
    });
  }

  async function onConfirm() {
    if (!window.confirm(`✅ 確定確認入帳 ${formatMoney(receipt.amount)}？會自動建立收據文件同正式分錄。`)) return;
    await run("confirm", async () => {
      const res = await confirmM.mutateAsync({ id: receipt.id, bankAccountCode: bank });
      const no = res.journalEntryNo ? `（分錄 #${res.journalEntryNo}）` : "";
      return res.alreadyConfirmed
        ? "ℹ️ 呢張收據之前已經確認咗。"
        : `✅ 已確認入帳，收據號 ${res.receipt.receiptDocNo ?? ""}${no}，學費單狀態已更新。`;
    });
  }

  async function onReject() {
    const reason = window.prompt("❌ 拒絕原因（可留空）");
    if (reason === null) return;
    await run("reject", async () => {
      await rejectM.mutateAsync({ id: receipt.id, reason: toNullable(reason) });
      return "❌ 已拒絕呢張收據。";
    });
  }

  async function onRefund() {
    if (
      !window.confirm(
        `↩️ 確定退款（沖銷）呢張 ${formatMoney(receipt.amount)} 已確認收據？會作廢對應收據文件並反向沖銷分錄，學費單狀態會重新計算。`,
      )
    ) {
      return;
    }
    const reason = window.prompt("↩️ 退款原因（例如：家長取消／重複入數）");
    if (reason === null) return;
    await run("refund", async () => {
      const res = await refundM.mutateAsync({ receiptId: receipt.id, reason: toNullable(reason) });
      return `↩️ 已退款（沖銷收據），學費單狀態更新為 ${INVOICE_STATUS_LABEL[res.invoiceStatus] ?? res.invoiceStatus}。`;
    });
  }

  const refundInfo = refundInfoOf(receipt.extractedJson);

  async function onDownloadPdf() {
    if (!receipt.tradeDocumentId) return;
    setRowError(null);
    setBusy("pdf");
    try {
      const res = await utils.client.tradeDocument.pdf.query({ id: receipt.tradeDocumentId });
      downloadBase64Pdf(res.filename, res.pdfBase64);
    } catch (err) {
      setRowError(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <tr className="border-b border-slate-100 align-top">
      <td className="px-4 py-2">
        <StatusBadge
          label={RECEIPT_STATUS_LABEL[receipt.status] ?? receipt.status}
          className={RECEIPT_STATUS_CLASS[receipt.status] ?? RECEIPT_STATUS_CLASS.PENDING}
        />
      </td>
      <td className="px-4 py-2 font-mono text-xs font-semibold">{formatMoney(receipt.amount)}</td>
      <td className="px-4 py-2 text-xs text-slate-600">{receipt.paymentDate ? formatDate(receipt.paymentDate) : "—"}</td>
      <td className="px-4 py-2 text-xs">
        <div>{receipt.payerName ?? "—"}</div>
        {receipt.bankRef && <div className="text-slate-400">參考：{receipt.bankRef}</div>}
      </td>
      <td className="px-4 py-2 text-xs text-slate-600">{receipt.studentName ?? "—"}</td>
      <td className="px-4 py-2 text-xs">
        <div className="font-mono">{receipt.invoiceDocNo ?? "—"}</div>
        <div className="text-slate-400">
          {MATCH_METHOD_LABEL[receipt.matchMethod] ?? receipt.matchMethod}
          {` · 信心 ${Math.round((receipt.matchConfidence ?? 0) * 100)}%`}
        </div>
        {(receipt.sourceFilename || receipt.sourceSha256) && (
          <div className="mt-1 space-y-0.5 text-[11px] text-slate-500">
            {receipt.sourceFilename && (
              <div data-testid="receipt-source-filename" className="break-all">
                📄 來源檔案：{receipt.sourceFilename}
              </div>
            )}
            {receipt.sourceSha256 && (
              <div data-testid="receipt-source-sha" className="font-mono" title={receipt.sourceSha256}>
                🔐 SHA256：{receipt.sourceSha256.slice(0, 12)}…
              </div>
            )}
          </div>
        )}
        {receipt.hasSourceFile && (
          <a
            data-testid="receipt-original-link"
            href={`/api/education/receipts/${receipt.id}/file`}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-1 inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] font-medium text-blue-600 hover:bg-blue-50"
          >
            🖼️ 睇原圖
          </a>
        )}
        {refundInfo && (
          <div data-testid="receipt-refund-note" className="mt-1 text-[11px] text-red-600">
            ↩️ 已退款{refundInfo.reason ? `：${refundInfo.reason}` : ""}
            {refundInfo.refundedAt ? `（${formatDateTime(refundInfo.refundedAt)}）` : ""}
          </div>
        )}
        {receipt.extractedJson != null && (
          <details data-testid="receipt-extracted-json" className="mt-1 text-[11px] text-slate-500">
            <summary className="cursor-pointer select-none text-slate-600">
              🧾 原始擷取資料（JSON）
            </summary>
            <pre className="mt-1 max-h-48 overflow-auto rounded border border-slate-200 bg-slate-50 p-1.5 font-mono text-[10px] leading-tight text-slate-700">
              {JSON.stringify(receipt.extractedJson, null, 2)}
            </pre>
          </details>
        )}
      </td>
      <td className="px-4 py-2 text-xs">
        <div className="font-mono">{receipt.receiptDocNo ?? "—"}</div>
        <div className="text-slate-400">{formatDateTime(receipt.createdAt)}</div>
      </td>
      <td className="px-4 py-2">
        {locked ? (
          <div className="flex flex-wrap gap-1.5">
            {receipt.tradeDocumentId && (
              <Button
                variant="secondary"
                size="sm"
                loading={busy === "pdf"}
                onClick={onDownloadPdf}
                icon={<Icon name="download" size={14} />}
              >
                📄 收據 PDF
              </Button>
            )}
            {receipt.status === "CONFIRMED" && (
              <Button
                variant="danger"
                size="sm"
                loading={busy === "refund"}
                disabled={busy !== null}
                onClick={onRefund}
                icon={<Icon name="x" size={14} />}
              >
                ↩️ 退款（沖銷收據）
              </Button>
            )}
            {receipt.status === "REJECTED" && (
              <span className="text-xs text-slate-400">{refundInfo ? "已退款" : "已拒絕"}</span>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap items-end gap-1.5">
              <select
                className={`${inputClass} h-9 w-44 py-1 text-xs`}
                value={attachDocNo}
                onChange={(e) => setAttachDocNo(e.target.value)}
                aria-label="揀學費單配對"
              >
                <option value="">— 揀學費單 —</option>
                {openInvoiceDocNos.map((docNo) => (
                  <option key={docNo} value={docNo}>
                    {docNo}
                  </option>
                ))}
              </select>
              <Button
                variant="secondary"
                size="sm"
                loading={busy === "attach"}
                disabled={busy !== null}
                onClick={onAttach}
                icon={<Icon name="link" size={14} />}
              >
                🔗 配對
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <select
                className={`${inputClass} h-9 w-28 py-1 text-xs`}
                value={bank}
                onChange={(e) => setBank(e.target.value as "1102" | "1101")}
                aria-label="入帳戶口"
              >
                <option value="1102">🏦 銀行</option>
                <option value="1101">💵 現金</option>
              </select>
              <Button
                variant="primary"
                size="sm"
                loading={busy === "confirm"}
                disabled={busy !== null || !receipt.invoiceDocNo}
                onClick={onConfirm}
                icon={<Icon name="check" size={14} />}
              >
                ✅ 確認入帳
              </Button>
              <Button
                variant="danger"
                size="sm"
                loading={busy === "reject"}
                disabled={busy !== null}
                onClick={onReject}
                icon={<Icon name="x" size={14} />}
              >
                ❌ 拒絕
              </Button>
            </div>
            {!receipt.invoiceDocNo && (
              <p className="text-[11px] text-amber-600">未配對學費單：先揀學費單撳「🔗 配對」才可以確認入帳。</p>
            )}
          </div>
        )}
        {rowError && <p className="mt-1 text-xs text-red-600">{rowError}</p>}
        {rowSuccess && <p className="mt-1 text-xs text-green-700">{rowSuccess}</p>}
      </td>
    </tr>
  );
}

export function ReceiptsManager() {
  const [statusFilter, setStatusFilter] = useState("");
  const receiptsQ = trpc.education.receipt.list.useQuery(statusFilter ? { status: statusFilter } : {});
  const invoicesQ = trpc.education.tuition.list.useQuery({});
  const createM = trpc.education.receipt.create.useMutation();

  const [amount, setAmount] = useState("");
  const [payerName, setPayerName] = useState("");
  const [paymentDate, setPaymentDate] = useState(() => todayString());
  const [bankRef, setBankRef] = useState("");
  const [studentName, setStudentName] = useState("");
  const [invoiceDocNo, setInvoiceDocNo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // ---- upload receipt photo / PDF ----
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [upAmount, setUpAmount] = useState("");
  const [upPayer, setUpPayer] = useState("");
  const [upPaymentDate, setUpPaymentDate] = useState(() => todayString());
  const [upBankRef, setUpBankRef] = useState("");
  const [upStudent, setUpStudent] = useState("");
  const [upInvoice, setUpInvoice] = useState("");
  const [upReason, setUpReason] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);

  const receipts = receiptsQ.data?.receipts ?? [];
  const openInvoices = (invoicesQ.data?.invoices ?? []).filter(
    (inv) => inv.docNo && (inv.status === "ISSUED" || inv.status === "PARTIAL"),
  );
  const openInvoiceDocNos = openInvoices.map((inv) => inv.docNo as string);

  async function onUpload(e: FormEvent) {
    e.preventDefault();
    setUploadError(null);
    setUploadSuccess(null);
    if (!uploadFile) {
      setUploadError("請先揀收據相片或 PDF 檔案");
      return;
    }
    const form = new FormData();
    form.append("file", uploadFile);
    if (upAmount.trim()) form.append("amount", upAmount.trim());
    if (upPayer.trim()) form.append("payer", upPayer.trim());
    if (upPaymentDate.trim()) form.append("paymentDate", upPaymentDate.trim());
    if (upBankRef.trim()) form.append("bankRef", upBankRef.trim());
    if (upStudent.trim()) form.append("student", upStudent.trim());
    if (upInvoice) form.append("invoice", upInvoice);
    if (upReason.trim()) form.append("reason", upReason.trim());
    setUploading(true);
    try {
      const res = await fetch("/api/education/receipts/upload", { method: "POST", body: form });
      const data = (await res.json().catch(() => null)) as
        | {
            ok?: boolean;
            duplicate?: boolean;
            message?: string;
            receipt?: { status: string; amount: string; invoiceDocNo?: string | null };
          }
        | null;
      if (!res.ok || !data?.ok || !data.receipt) {
        setUploadError(data?.message ?? `上載失敗（HTTP ${res.status}）`);
        return;
      }
      const r = data.receipt;
      setUploadSuccess(
        data.duplicate
          ? `ℹ️ ${data.message ?? "相同內容嘅收據之前已經上載過"}（${RECEIPT_STATUS_LABEL[r.status] ?? r.status} · ${formatMoney(r.amount)}）。`
          : `✅ ${data.message ?? "已上載收據"}，狀態：${RECEIPT_STATUS_LABEL[r.status] ?? r.status}${
              r.invoiceDocNo ? "" : "（未配對學費單，請人手配對）"
            }。`,
      );
      setUploadFile(null);
      setUpAmount("");
      setUpPayer("");
      setUpPaymentDate(todayString());
      setUpBankRef("");
      setUpStudent("");
      setUpInvoice("");
      setUpReason("");
      if (fileInputRef.current) fileInputRef.current.value = "";
      await Promise.all([receiptsQ.refetch(), invoicesQ.refetch()]);
    } catch (err) {
      setUploadError(friendlyError(err));
    } finally {
      setUploading(false);
    }
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (!amount.trim()) {
      setError("請填收據金額");
      return;
    }
    try {
      const res = await createM.mutateAsync({
        amount: amount.trim(),
        paymentDate: toNullable(paymentDate),
        payerName: toNullable(payerName),
        studentName: toNullable(studentName),
        bankRef: toNullable(bankRef),
        invoiceDocNo: toNullable(invoiceDocNo),
      });
      const r = res.receipt;
      setSuccess(
        res.duplicate
          ? `ℹ️ 呢張收據之前已經入過（${RECEIPT_STATUS_LABEL[r.status] ?? r.status} · ${formatMoney(r.amount)}）。`
          : `✅ 已新增收據 ${formatMoney(r.amount)}，狀態：${RECEIPT_STATUS_LABEL[r.status] ?? r.status}${
              r.invoiceDocNo ? `，配對到學費單 ${r.invoiceDocNo}` : "，未配對到學費單"
            }。`,
      );
      setAmount("");
      setPayerName("");
      setPaymentDate(todayString());
      setBankRef("");
      setStudentName("");
      setInvoiceDocNo("");
      await receiptsQ.refetch();
    } catch (err) {
      setError(friendlyError(err));
    }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={onUpload} className={cardClass} data-testid="receipt-upload-form">
        <h2 className="font-semibold text-slate-900">📤 上載收據相片／PDF</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field
            label="🖼️ 收據檔案（JPG／PNG／WEBP／PDF，上限 8MB）*"
            className="lg:col-span-2"
            hint="上載後會自動比對學費單（單號／姓名＋金額），唔會自動入帳"
          >
            <input
              ref={fileInputRef}
              data-testid="receipt-upload-file"
              type="file"
              accept="image/jpeg,image/png,image/webp,application/pdf"
              className={inputClass}
              onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
            />
          </Field>
          <Field label="💰 金額（$）">
            <input
              className={inputClass}
              inputMode="decimal"
              value={upAmount}
              onChange={(e) => setUpAmount(e.target.value)}
              placeholder="例如：600"
              data-testid="receipt-upload-amount"
            />
          </Field>
          <Field label="👤 付款人">
            <input
              className={inputClass}
              value={upPayer}
              onChange={(e) => setUpPayer(e.target.value)}
              placeholder="例如：陳太"
              data-testid="receipt-upload-payer"
            />
          </Field>
          <Field label="📅 付款日期">
            <input
              className={inputClass}
              type="date"
              value={upPaymentDate}
              onChange={(e) => setUpPaymentDate(e.target.value)}
            />
          </Field>
          <Field label="🔢 銀行參考編號">
            <input
              className={inputClass}
              value={upBankRef}
              onChange={(e) => setUpBankRef(e.target.value)}
              placeholder="例如：FPS-20261230-001"
            />
          </Field>
          <Field label="🎓 學生姓名">
            <input
              className={inputClass}
              value={upStudent}
              onChange={(e) => setUpStudent(e.target.value)}
              placeholder="例如：陳小明"
            />
          </Field>
          <Field label="🧾 對應學費單">
            <select
              className={inputClass}
              value={upInvoice}
              onChange={(e) => setUpInvoice(e.target.value)}
              data-testid="receipt-upload-invoice"
            >
              <option value="">— 留空：自動配對 —</option>
              {openInvoiceDocNos.map((docNo) => (
                <option key={docNo} value={docNo}>
                  {docNo}
                </option>
              ))}
            </select>
          </Field>
          <Field label="📝 備註／原因" className="lg:col-span-2">
            <input
              className={inputClass}
              value={upReason}
              onChange={(e) => setUpReason(e.target.value)}
              placeholder="例如：轉數快入數收據"
            />
          </Field>
        </div>
        <ErrorNote message={uploadError} />
        <SuccessNote message={uploadSuccess} />
        <Button
          type="submit"
          variant="primary"
          loading={uploading}
          icon={<Icon name="folder" size={16} />}
        >
          📤 上載並自動配對
        </Button>
        <p className="text-[11px] text-slate-400">
          相同檔案（SHA-256）重複上載會提示並重用現有紀錄；OCR 由 bot／人手填寫上面欄位提供。
        </p>
      </form>

      <form onSubmit={onCreate} className={cardClass}>
        <h2 className="font-semibold text-slate-900">➕ 登記收據（銀行入數／轉數快／現金）</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="💰 金額（$）*">
            <input
              className={inputClass}
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="例如：1200"
              required
            />
          </Field>
          <Field label="👤 付款人">
            <input className={inputClass} value={payerName} onChange={(e) => setPayerName(e.target.value)} placeholder="例如：陳太" />
          </Field>
          <Field label="📅 付款日期">
            <input className={inputClass} type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} />
          </Field>
          <Field label="🔢 銀行參考編號">
            <input className={inputClass} value={bankRef} onChange={(e) => setBankRef(e.target.value)} placeholder="例如：FPS-20261230-001" />
          </Field>
          <Field label="🎓 學生姓名" hint="冇填學費單號時，系統會用姓名＋金額自動配對">
            <input className={inputClass} value={studentName} onChange={(e) => setStudentName(e.target.value)} placeholder="例如：陳小明" />
          </Field>
          <Field label="🧾 對應學費單" className="lg:col-span-2">
            <select className={inputClass} value={invoiceDocNo} onChange={(e) => setInvoiceDocNo(e.target.value)}>
              <option value="">— 留空：自動配對 —</option>
              {openInvoiceDocNos.map((docNo) => (
                <option key={docNo} value={docNo}>
                  {docNo}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <ErrorNote message={error} />
        <SuccessNote message={success} />
        <Button type="submit" variant="primary" loading={createM.isPending} icon={<Icon name="save" size={16} />}>
          💾 儲存收據
        </Button>
      </form>

      <div className={`${cardClass} overflow-hidden p-0`}>
        <div className="flex flex-wrap items-end justify-between gap-3 px-4 pt-4">
          <h2 className="font-semibold text-slate-900">🧾 收據核對（{receipts.length}）</h2>
          <Field label="🔎 按狀態篩選" className="w-44">
            <select className={inputClass} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="">全部狀態</option>
              <option value="PENDING">🟡 待確認</option>
              <option value="NEEDS_REVIEW">🔍 需人手核對</option>
              <option value="CONFIRMED">✅ 已確認入帳</option>
              <option value="REJECTED">❌ 已拒絕</option>
            </select>
          </Field>
        </div>
        {receiptsQ.isLoading ? (
          <p className="px-4 py-6 text-sm text-slate-500">載入中…</p>
        ) : receiptsQ.error ? (
          <p className="px-4 py-6 text-sm text-red-600">{friendlyError(receiptsQ.error)}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50">
                  <th className={thClass}>狀態</th>
                  <th className={thClass}>金額</th>
                  <th className={thClass}>付款日</th>
                  <th className={thClass}>付款人／參考</th>
                  <th className={thClass}>學生</th>
                  <th className={thClass}>學費單</th>
                  <th className={thClass}>收據號／登記時間</th>
                  <th className={thClass}>操作</th>
                </tr>
              </thead>
              <tbody>
                {receipts.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                      未有任何收據紀錄。
                    </td>
                  </tr>
                ) : (
                  receipts.map((r) => (
                    <ReceiptRow
                      key={r.id}
                      receipt={r as ReceiptRowData}
                      openInvoiceDocNos={openInvoiceDocNos}
                      onChanged={async () => {
                        await Promise.all([receiptsQ.refetch(), invoicesQ.refetch()]);
                      }}
                    />
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
