"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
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
  paidAmount: string;
  remainingAmount: string;
  status: string;
};

type PayLinkState = {
  invoiceId: string;
  docNo: string;
  amount: string;
  url: string;
};

export function TuitionManager() {
  const utils = trpc.useUtils();
  const [filterPeriod, setFilterPeriod] = useState(() => currentPeriod());
  const invoicesQ = trpc.education.tuition.list.useQuery({ period: filterPeriod || undefined });
  const enrollmentsQ = trpc.education.enrollment.list.useQuery({ status: "ACTIVE" });
  const partiesQ = trpc.education.party.list.useQuery();
  const generateM = trpc.education.tuition.generate.useMutation();
  const voidM = trpc.education.tuition.void.useMutation();
  const createReceiptM = trpc.education.receipt.create.useMutation();
  const confirmReceiptM = trpc.education.receipt.confirm.useMutation();
  const payLinkM = trpc.education.payment.createLink.useMutation();
  const remindOverdueM = trpc.education.tuition.remindOverdue.useMutation();

  // ---- generate form ----
  const [enrollmentId, setEnrollmentId] = useState("");
  const [period, setPeriod] = useState(() => currentPeriod());
  const [issueDate, setIssueDate] = useState(() => todayString());
  const [dueDate, setDueDate] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState<string | null>(null);

  // ---- table actions (void / payment link) ----
  const [voidBusy, setVoidBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [payLinkBusy, setPayLinkBusy] = useState<string | null>(null);
  const [payLink, setPayLink] = useState<PayLinkState | null>(null);
  const [payLinkError, setPayLinkError] = useState<string | null>(null);
  const [overdueBusy, setOverdueBusy] = useState(false);
  const [overdueNotice, setOverdueNotice] = useState<string | null>(null);
  const [overdueError, setOverdueError] = useState<string | null>(null);

  // ---- quick receive (receipt → confirm) ----
  const quickPanelRef = useRef<HTMLDivElement | null>(null);
  const [quickInvoice, setQuickInvoice] = useState<InvoiceRow | null>(null);
  const [quickAmount, setQuickAmount] = useState("");
  const [quickPayer, setQuickPayer] = useState("");
  const [quickDate, setQuickDate] = useState(() => todayString());
  const [quickBankRef, setQuickBankRef] = useState("");
  const [quickBank, setQuickBank] = useState<"1102" | "1101">("1102");
  const [quickBusy, setQuickBusy] = useState(false);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [quickSuccess, setQuickSuccess] = useState<string | null>(null);

  // ---- parent statement ----
  const [statementPartyId, setStatementPartyId] = useState("");
  const [statementPeriod, setStatementPeriod] = useState(() => currentPeriod());
  const [statementBusy, setStatementBusy] = useState(false);
  const [statementError, setStatementError] = useState<string | null>(null);
  const [statementSuccess, setStatementSuccess] = useState<string | null>(null);

  const invoices = (invoicesQ.data?.invoices ?? []) as InvoiceRow[];
  const enrollments = enrollmentsQ.data?.enrollments ?? [];
  const parties = partiesQ.data?.parties ?? [];

  useEffect(() => {
    if (quickInvoice) {
      quickPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [quickInvoice]);

  async function onRemindOverdue() {
    setOverdueBusy(true);
    setOverdueError(null);
    setOverdueNotice(null);
    try {
      const res = await remindOverdueM.mutateAsync({});
      const s = res.summary;
      setOverdueNotice(
        `📧 已發送逾期催繳通知（截至 ${s.asOf}）：檢查 ${s.checked} 張學費單、新建立 ${s.queued} 則、已發送 ${s.sent} 則、失敗 ${s.failed} 則、略過 ${s.skipped} 則（7 日內已通知 ${s.deduped} 則／缺電郵 ${s.noEmail} 則）`,
      );
      await invoicesQ.refetch();
      await utils.education.notifications.invalidate();
    } catch (err) {
      setOverdueError(friendlyError(err));
    } finally {
      setOverdueBusy(false);
    }
  }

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

  function openQuickReceive(inv: InvoiceRow) {
    if (!inv.docNo) {
      setActionError("呢張學費單未有文件編號，無法收款");
      return;
    }
    setActionError(null);
    setActionSuccess(null);
    setQuickError(null);
    setQuickSuccess(null);
    setQuickInvoice(inv);
    setQuickAmount(inv.remainingAmount);
    setQuickPayer(inv.partyName);
    setQuickDate(todayString());
    setQuickBankRef("");
  }

  async function onQuickReceive(e: FormEvent) {
    e.preventDefault();
    if (!quickInvoice) return;
    setQuickError(null);
    setQuickSuccess(null);
    if (!quickInvoice.docNo) {
      setQuickError("學費單未有文件編號，無法收款");
      return;
    }
    if (!quickAmount.trim()) {
      setQuickError("請填收款金額");
      return;
    }
    setQuickBusy(true);
    try {
      const created = await createReceiptM.mutateAsync({
        invoiceDocNo: quickInvoice.docNo,
        amount: quickAmount.trim(),
        paymentDate: toNullable(quickDate),
        payerName: toNullable(quickPayer),
        bankRef: toNullable(quickBankRef),
      });
      if (created.duplicate) {
        setQuickError("呢張收據之前已經登記過，請到「🧾 收據核對」處理。");
        return;
      }
      const confirmed = await confirmReceiptM.mutateAsync({
        id: created.receipt.id,
        bankAccountCode: quickBank,
      });
      const no = confirmed.journalEntryNo ? `（分錄 #${confirmed.journalEntryNo}）` : "";
      setQuickSuccess(
        `✅ 已收款 ${formatMoney(created.receipt.amount)}，收據號 ${confirmed.receipt.receiptDocNo ?? ""}${no}，學費單狀態已更新。`,
      );
      setQuickBankRef("");
      const refreshed = await invoicesQ.refetch();
      const updated = ((refreshed.data?.invoices ?? []) as InvoiceRow[]).find(
        (row) => row.id === quickInvoice.id,
      );
      if (
        !updated ||
        updated.status === "PAID" ||
        updated.status === "VOID" ||
        Number(updated.remainingAmount) <= 0
      ) {
        setQuickInvoice(null);
      } else {
        setQuickInvoice(updated);
        setQuickAmount(updated.remainingAmount);
        setQuickPayer(updated.partyName);
      }
    } catch (err) {
      setQuickError(friendlyError(err));
    } finally {
      setQuickBusy(false);
    }
  }

  async function onVoidInvoice(inv: InvoiceRow) {
    setActionError(null);
    setActionSuccess(null);
    if (
      !window.confirm(
        `🚫 確定作廢學費單 ${inv.docNo ?? ""}（${inv.studentName} · ${formatMoney(inv.total)}）？會一併作廢發票文件並反向沖銷分錄。`,
      )
    ) {
      return;
    }
    const reason = window.prompt("🚫 作廢原因（例如：更換課程／金額調整；作廢後可重新產生新學費單）");
    if (reason === null) return;
    setVoidBusy(inv.id);
    try {
      const res = await voidM.mutateAsync({ invoiceId: inv.id, reason: toNullable(reason) });
      setActionSuccess(
        `🚫 已作廢學費單 ${res.tuitionInvoice.docNo ?? inv.docNo ?? ""}；可以重新產生新學費單（調整流程：先作廢、後重產）。`,
      );
      if (quickInvoice?.id === inv.id) setQuickInvoice(null);
      if (payLink?.invoiceId === inv.id) setPayLink(null);
      await invoicesQ.refetch();
    } catch (err) {
      setActionError(friendlyError(err));
    } finally {
      setVoidBusy(null);
    }
  }

  async function onCreatePayLink(inv: InvoiceRow) {
    setActionError(null);
    setActionSuccess(null);
    setPayLinkError(null);
    setPayLink(null);
    setPayLinkBusy(inv.id);
    try {
      const res = await payLinkM.mutateAsync({ invoiceId: inv.id });
      setPayLink({
        invoiceId: inv.id,
        docNo: res.invoiceDocNo,
        amount: res.amount,
        url: res.url,
      });
    } catch (err) {
      setPayLinkError(friendlyError(err));
    } finally {
      setPayLinkBusy(null);
    }
  }

  async function copyPayLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setActionSuccess("📋 已複製付款連結");
    } catch {
      setPayLinkError("複製失敗，請人手揀選連結複製");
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
          <div className="flex flex-wrap items-end gap-2">
            <Field label="🔎 按期別篩選" className="w-44">
              <input
                className={inputClass}
                type="month"
                value={filterPeriod}
                onChange={(e) => setFilterPeriod(e.target.value)}
              />
            </Field>
            <Button
              variant="secondary"
              size="sm"
              loading={overdueBusy}
              onClick={onRemindOverdue}
              icon={<Icon name="send" size={14} />}
              data-testid="tuition-remind-overdue-btn"
            >
              📧 發送逾期催繳通知（學生＋家長）
            </Button>
          </div>
        </div>
        {(overdueNotice || overdueError) && (
          <div className="space-y-2 px-4 pt-3">
            <SuccessNote message={overdueNotice} />
            <ErrorNote message={overdueError} />
          </div>
        )}

        {quickInvoice && (
          <div
            id="quick-receipt-panel"
            ref={quickPanelRef}
            data-testid="quick-receipt-panel"
            className="mx-4 mt-3 rounded-xl border border-blue-200 bg-blue-50/60 p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                💰 收款：{quickInvoice.studentName} · {quickInvoice.docNo ?? "—"}（尚欠{" "}
                {formatMoney(quickInvoice.remainingAmount)}）
              </h3>
              <Button variant="ghost" size="sm" onClick={() => setQuickInvoice(null)} icon={<Icon name="x" size={14} />}>
                取消
              </Button>
            </div>
            <form onSubmit={onQuickReceive} className="mt-2 space-y-3">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <Field label="💰 收款金額（$）*">
                  <input
                    className={inputClass}
                    inputMode="decimal"
                    value={quickAmount}
                    onChange={(e) => setQuickAmount(e.target.value)}
                    required
                    data-testid="quick-amount"
                  />
                </Field>
                <Field label="👤 付款人">
                  <input
                    className={inputClass}
                    value={quickPayer}
                    onChange={(e) => setQuickPayer(e.target.value)}
                    data-testid="quick-payer"
                  />
                </Field>
                <Field label="📅 付款日期">
                  <input
                    className={inputClass}
                    type="date"
                    value={quickDate}
                    onChange={(e) => setQuickDate(e.target.value)}
                  />
                </Field>
                <Field label="🔢 銀行參考編號">
                  <input
                    className={inputClass}
                    value={quickBankRef}
                    onChange={(e) => setQuickBankRef(e.target.value)}
                    placeholder="例如：FPS-20261230-001"
                  />
                </Field>
                <Field label="🏦 入帳戶口">
                  <select
                    className={inputClass}
                    value={quickBank}
                    onChange={(e) => setQuickBank(e.target.value as "1102" | "1101")}
                    data-testid="quick-bank"
                  >
                    <option value="1102">🏦 銀行</option>
                    <option value="1101">💵 現金</option>
                  </select>
                </Field>
              </div>
              <ErrorNote message={quickError} />
              <SuccessNote message={quickSuccess} />
              <Button
                type="submit"
                variant="primary"
                size="sm"
                loading={quickBusy}
                icon={<Icon name="check" size={14} />}
              >
                ✅ 建立收據並確認入帳
              </Button>
            </form>
          </div>
        )}

        <div className="space-y-1 px-4 pt-3">
          <ErrorNote message={actionError} />
          <SuccessNote message={actionSuccess} />
          {payLinkError && (
            <p
              role="alert"
              data-testid="payment-link-error"
              className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800"
            >
              ⚠️ {payLinkError}
            </p>
          )}
          {payLink && (
            <div
              data-testid="payment-link-result"
              className="flex flex-wrap items-center gap-2 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800"
            >
              <span className="font-medium">
                🔗 {payLink.docNo} 付款連結（${formatMoney(payLink.amount)}）：
              </span>
              <a href={payLink.url} target="_blank" rel="noopener noreferrer" className="break-all font-mono text-xs text-blue-700 underline">
                {payLink.url}
              </a>
              <Button variant="secondary" size="sm" onClick={() => copyPayLink(payLink.url)} icon={<Icon name="save" size={14} />}>
                📋 複製連結
              </Button>
            </div>
          )}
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
                  <th className={thClass}>已收</th>
                  <th className={thClass}>餘額</th>
                  <th className={thClass}>狀態</th>
                  <th className={thClass}>操作</th>
                </tr>
              </thead>
              <tbody>
                {invoices.length === 0 ? (
                  <tr>
                    <td colSpan={13} className="px-4 py-8 text-center text-slate-400">
                      呢個期別未有任何學費單。
                    </td>
                  </tr>
                ) : (
                  invoices.map((inv) => {
                    const open = inv.status === "ISSUED" || inv.status === "PARTIAL";
                    return (
                      <tr key={inv.id} className="border-b border-slate-100" data-testid={`invoice-row-${inv.docNo ?? inv.id}`}>
                        <td className="whitespace-nowrap px-4 py-2 font-mono text-xs">{inv.period}</td>
                        <td className="px-4 py-2">
                          <div className="whitespace-nowrap font-medium text-slate-900">{inv.studentName}</div>
                          <div className="font-mono text-[11px] text-slate-500">{inv.studentNo}</div>
                        </td>
                        <td className="px-4 py-2 text-xs text-slate-600">
                          <div>{inv.courseName}</div>
                          {inv.className && <div className="text-slate-400">{inv.className}</div>}
                        </td>
                        <td className="px-4 py-2 text-xs text-slate-600">{inv.partyName}</td>
                        <td className="whitespace-nowrap px-4 py-2 font-mono text-xs">{inv.docNo ?? "—"}</td>
                        <td className="whitespace-nowrap px-4 py-2 text-xs text-slate-500">
                          <div>{inv.issueDate ? formatDate(inv.issueDate) : "—"}</div>
                          {inv.dueDate && <div>到期 {formatDate(inv.dueDate)}</div>}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2 font-mono text-xs">{formatMoney(inv.subtotal)}</td>
                        <td className="whitespace-nowrap px-4 py-2 font-mono text-xs">{formatMoney(inv.discount)}</td>
                        <td className="whitespace-nowrap px-4 py-2 font-mono text-xs font-semibold">{formatMoney(inv.total)}</td>
                        <td className="whitespace-nowrap px-4 py-2 font-mono text-xs text-green-700" data-testid="invoice-paid">
                          {formatMoney(inv.paidAmount ?? "0")}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2 font-mono text-xs font-semibold text-amber-700" data-testid="invoice-remaining">
                          {formatMoney(inv.remainingAmount ?? inv.total)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2">
                          <span data-testid="invoice-status">
                            <StatusBadge
                              label={INVOICE_STATUS_LABEL[inv.status] ?? inv.status}
                              className={INVOICE_STATUS_CLASS[inv.status] ?? INVOICE_STATUS_CLASS.ISSUED}
                            />
                          </span>
                        </td>
                        <td className="px-4 py-2">
                          <div className="flex flex-wrap gap-1.5">
                            {open && inv.docNo && (
                              <Button
                                variant="primary"
                                size="sm"
                                data-testid="invoice-receive-btn"
                                onClick={() => openQuickReceive(inv)}
                                icon={<Icon name="card" size={14} />}
                              >
                                💰 收款
                              </Button>
                            )}
                            {open && (
                              <Button
                                variant="secondary"
                                size="sm"
                                loading={payLinkBusy === inv.id}
                                data-testid="invoice-paylink-btn"
                                onClick={() => onCreatePayLink(inv)}
                                icon={<Icon name="send" size={14} />}
                              >
                                🔗 付款連結
                              </Button>
                            )}
                            {inv.status === "ISSUED" && (
                              <Button
                                variant="danger"
                                size="sm"
                                loading={voidBusy === inv.id}
                                disabled={voidBusy !== null}
                                data-testid="invoice-void-btn"
                                onClick={() => onVoidInvoice(inv)}
                                icon={<Icon name="trash" size={14} />}
                              >
                                🚫 作廢學費單
                              </Button>
                            )}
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
                    );
                  })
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
