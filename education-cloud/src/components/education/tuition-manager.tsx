"use client";

import { useState, type FormEvent } from "react";
import { trpc } from "@/lib/trpc/client";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/icons";
import { formatDate, formatMoney, friendlyError } from "@/lib/display";
import {
  ErrorNote,
  Field,
  INVOICE_STATUS_CLASS,
  INVOICE_STATUS_LABEL,
  SuccessNote,
  StatusBadge,
  cardClass,
  downloadBase64Pdf,
  inputClass,
  pdfBlobFromBase64,
  thClass,
  toNullable,
} from "@/components/education/shared";

function currentPeriod(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function todayString(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

type InvoiceRow = {
  id: string;
  period: string;
  studentNo: string;
  studentName: string;
  courseName: string;
  className: string | null;
  partyName: string;
  docNo: string | null;
  tradeDocumentId: string | null;
  issueDate: string | null;
  dueDate: string | null;
  subtotal: string;
  discount: string;
  total: string;
  status: string;
};

export function TuitionManager() {
  const utils = trpc.useUtils();
  const [filterPeriod, setFilterPeriod] = useState(() => currentPeriod());
  const invoicesQ = trpc.education.tuition.list.useQuery({ period: filterPeriod || undefined });
  const enrollmentsQ = trpc.education.enrollment.list.useQuery({ status: "ACTIVE" });
  const partiesQ = trpc.education.party.list.useQuery();
  const generateM = trpc.education.tuition.generate.useMutation();

  // ---- generate form ----
  const [enrollmentId, setEnrollmentId] = useState("");
  const [period, setPeriod] = useState(() => currentPeriod());
  const [issueDate, setIssueDate] = useState(() => todayString());
  const [dueDate, setDueDate] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState<string | null>(null);

  // ---- parent statement ----
  const [statementPartyId, setStatementPartyId] = useState("");
  const [statementPeriod, setStatementPeriod] = useState(() => currentPeriod());
  const [statementBusy, setStatementBusy] = useState(false);
  const [statementError, setStatementError] = useState<string | null>(null);
  const [statementSuccess, setStatementSuccess] = useState<string | null>(null);

  const invoices = (invoicesQ.data?.invoices ?? []) as InvoiceRow[];
  const enrollments = enrollmentsQ.data?.enrollments ?? [];
  const parties = partiesQ.data?.parties ?? [];

  async function onGenerate(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (!enrollmentId) {
      setError("請揀一條報讀紀錄");
      return;
    }
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
      setError("期別格式要係 YYYY-MM，例如 2026-12");
      return;
    }
    try {
      const res = await generateM.mutateAsync({
        enrollmentId,
        period,
        issueDate: issueDate || undefined,
        dueDate: toNullable(dueDate),
      });
      const inv = res.tuitionInvoice;
      setSuccess(
        res.created
          ? `✅ 已為 ${inv.studentName} 產生 ${inv.period} 學費單 ${inv.docNo ?? ""}，總額 ${formatMoney(inv.total)}，已自動入帳。`
          : `ℹ️ ${inv.studentName} 嘅 ${inv.period} 學費單已經存在（${inv.docNo ?? ""}），冇重複產生。`,
      );
      await invoicesQ.refetch();
    } catch (err) {
      setError(friendlyError(err));
    }
  }

  async function fetchInvoicePdf(invoice: InvoiceRow) {
    if (!invoice.tradeDocumentId) {
      throw new Error("呢張學費單冇對應文件，未能下載 PDF");
    }
    const res = await utils.client.tradeDocument.pdf.query({ id: invoice.tradeDocumentId });
    return { filename: res.filename, pdfBase64: res.pdfBase64 };
  }

  async function downloadInvoicePdf(invoice: InvoiceRow) {
    setError(null);
    setPdfBusy(invoice.id);
    try {
      const res = await fetchInvoicePdf(invoice);
      downloadBase64Pdf(res.filename, res.pdfBase64);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setPdfBusy(null);
    }
  }

  async function viewInvoicePdf(invoice: InvoiceRow) {
    setError(null);
    const win = window.open("", "_blank");
    setPdfBusy(invoice.id);
    try {
      const res = await fetchInvoicePdf(invoice);
      const url = URL.createObjectURL(pdfBlobFromBase64(res.pdfBase64));
      if (win) {
        win.location.href = url;
      } else {
        downloadBase64Pdf(res.filename, res.pdfBase64);
      }
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      win?.close();
      setError(friendlyError(err));
    } finally {
      setPdfBusy(null);
    }
  }

  async function downloadStatement() {
    setStatementError(null);
    setStatementSuccess(null);
    if (!statementPartyId) {
      setStatementError("請揀家長／付款人");
      return;
    }
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(statementPeriod)) {
      setStatementError("期間格式要係 YYYY-MM，例如 2026-12");
      return;
    }
    setStatementBusy(true);
    try {
      const res = await utils.client.education.statement.pdf.query({
        partyId: statementPartyId,
        period: statementPeriod,
      });
      downloadBase64Pdf(res.filename, res.pdfBase64);
      setStatementSuccess(`✅ 已下載家長對帳單：${res.filename}`);
    } catch (err) {
      setStatementError(friendlyError(err));
    } finally {
      setStatementBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={onGenerate} className={cardClass}>
        <h2 className="font-semibold text-slate-900">➕ 產生學費單</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="📝 報讀紀錄（生效中）*" className="lg:col-span-2">
            <select className={inputClass} value={enrollmentId} onChange={(e) => setEnrollmentId(e.target.value)} required>
              <option value="">— 請揀學生嘅報讀紀錄 —</option>
              {enrollments.map((en) => (
                <option key={en.id} value={en.id}>
                  {en.student.name}（{en.student.studentNo}）· {en.course.name}
                  {en.courseClass ? ` / ${en.courseClass.name}` : ""} · 淨學費 {formatMoney(en.netFee)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="🗓️ 期別（YYYY-MM）*">
            <input
              className={inputClass}
              type="month"
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
              required
            />
          </Field>
          <Field label="📅 發出日期">
            <input className={inputClass} type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
          </Field>
          <Field label="📅 到期日">
            <input className={inputClass} type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </Field>
        </div>
        <ErrorNote message={error} />
        <SuccessNote message={success} />
        <Button
          type="submit"
          variant="primary"
          loading={generateM.isPending}
          icon={<Icon name="receipt" size={16} />}
        >
          🧾 產生學費單（自動入帳）
        </Button>
        {enrollments.length === 0 && (
          <p className="text-xs text-slate-400">未有生效中嘅報讀紀錄，請先去「📝 報讀管理」幫學生報讀課程。</p>
        )}
      </form>

      <div className={`${cardClass} overflow-hidden p-0`}>
        <div className="flex flex-wrap items-end justify-between gap-3 px-4 pt-4">
          <h2 className="font-semibold text-slate-900">💰 學費單（{invoices.length}）</h2>
          <Field label="🔎 按期別篩選" className="w-44">
            <input
              className={inputClass}
              type="month"
              value={filterPeriod}
              onChange={(e) => setFilterPeriod(e.target.value)}
            />
          </Field>
        </div>
        {invoicesQ.isLoading ? (
          <p className="px-4 py-6 text-sm text-slate-500">載入中…</p>
        ) : invoicesQ.error ? (
          <p className="px-4 py-6 text-sm text-red-600">{friendlyError(invoicesQ.error)}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50">
                  <th className={thClass}>期別</th>
                  <th className={thClass}>學生</th>
                  <th className={thClass}>課程／班別</th>
                  <th className={thClass}>付款人</th>
                  <th className={thClass}>學費單號</th>
                  <th className={thClass}>發出／到期</th>
                  <th className={thClass}>小計</th>
                  <th className={thClass}>折扣</th>
                  <th className={thClass}>總額</th>
                  <th className={thClass}>狀態</th>
                  <th className={thClass}>操作</th>
                </tr>
              </thead>
              <tbody>
                {invoices.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="px-4 py-8 text-center text-slate-400">
                      呢個期別未有任何學費單。
                    </td>
                  </tr>
                ) : (
                  invoices.map((inv) => (
                    <tr key={inv.id} className="border-b border-slate-100">
                      <td className="px-4 py-2 font-mono text-xs">{inv.period}</td>
                      <td className="px-4 py-2">
                        <div className="font-medium text-slate-900">{inv.studentName}</div>
                        <div className="font-mono text-[11px] text-slate-500">{inv.studentNo}</div>
                      </td>
                      <td className="px-4 py-2 text-xs text-slate-600">
                        <div>{inv.courseName}</div>
                        {inv.className && <div className="text-slate-400">{inv.className}</div>}
                      </td>
                      <td className="px-4 py-2 text-xs text-slate-600">{inv.partyName}</td>
                      <td className="px-4 py-2 font-mono text-xs">{inv.docNo ?? "—"}</td>
                      <td className="px-4 py-2 text-xs text-slate-500">
                        <div>{inv.issueDate ? formatDate(inv.issueDate) : "—"}</div>
                        {inv.dueDate && <div>到期 {formatDate(inv.dueDate)}</div>}
                      </td>
                      <td className="px-4 py-2 font-mono text-xs">{formatMoney(inv.subtotal)}</td>
                      <td className="px-4 py-2 font-mono text-xs">{formatMoney(inv.discount)}</td>
                      <td className="px-4 py-2 font-mono text-xs font-semibold">{formatMoney(inv.total)}</td>
                      <td className="px-4 py-2">
                        <StatusBadge
                          label={INVOICE_STATUS_LABEL[inv.status] ?? inv.status}
                          className={INVOICE_STATUS_CLASS[inv.status] ?? INVOICE_STATUS_CLASS.ISSUED}
                        />
                      </td>
                      <td className="px-4 py-2">
                        <div className="flex flex-wrap gap-1.5">
                          <Button
                            variant="secondary"
                            size="sm"
                            loading={pdfBusy === inv.id}
                            disabled={!inv.tradeDocumentId}
                            onClick={() => downloadInvoicePdf(inv)}
                            icon={<Icon name="download" size={14} />}
                          >
                            📄 下載 PDF
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={!inv.tradeDocumentId || pdfBusy !== null}
                            onClick={() => viewInvoicePdf(inv)}
                            icon={<Icon name="eye" size={14} />}
                          >
                            👁️ 預覽
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className={cardClass}>
        <h2 className="font-semibold text-slate-900">📑 家長月結對帳單 PDF</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="👨‍👩‍👧 家長／付款人 *" className="lg:col-span-2">
            <select
              className={inputClass}
              value={statementPartyId}
              onChange={(e) => setStatementPartyId(e.target.value)}
            >
              <option value="">— 請揀家長／付款人 —</option>
              {parties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.phone ? ` · ${p.phone}` : ""}
                </option>
              ))}
            </select>
          </Field>
          <Field label="🗓️ 對帳期間（YYYY-MM）*">
            <input
              className={inputClass}
              type="month"
              value={statementPeriod}
              onChange={(e) => setStatementPeriod(e.target.value)}
            />
          </Field>
          <div className="flex items-end">
            <Button
              variant="secondary"
              loading={statementBusy}
              onClick={downloadStatement}
              icon={<Icon name="download" size={16} />}
            >
              📄 下載家長對帳單 PDF
            </Button>
          </div>
        </div>
        <ErrorNote message={statementError} />
        <SuccessNote message={statementSuccess} />
        {parties.length === 0 && (
          <p className="text-xs text-slate-400">未有家長／付款人紀錄；新增學生時填家長資料就會自動建立。</p>
        )}
      </div>
    </div>
  );
}
