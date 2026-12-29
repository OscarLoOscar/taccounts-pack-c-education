"use client";

import { useState, type FormEvent } from "react";
import { trpc } from "@/lib/trpc/client";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/icons";
import { formatDate, formatMoney, friendlyError } from "@/lib/display";
import {
  DOC_STATUS_CLASS,
  DOC_STATUS_LABEL,
  DOC_TYPE_LABEL,
  ErrorNote,
  Field,
  StatusBadge,
  SuccessNote,
  cardClass,
  downloadBase64Pdf,
  inputClass,
  thClass,
  toNullable,
} from "@/components/education/shared";

type DocType = "QUOTE" | "INVOICE" | "RECEIPT" | "STATEMENT";

type LineRow = { description: string; qty: string; unit: string; unitPrice: string };

type DocRow = {
  id: string;
  docNo: string;
  docType: string;
  status: string;
  issueDate: Date | string;
  dueDate: Date | string | null;
  total: unknown;
  party?: { id: string; name: string } | null;
};

function todayString(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function DocRowView({
  doc,
  isAdmin,
  onChanged,
}: {
  doc: DocRow;
  isAdmin: boolean;
  onChanged: () => Promise<void>;
}) {
  const utils = trpc.useUtils();
  const issueM = trpc.tradeDocument.issue.useMutation();
  const voidM = trpc.tradeDocument.void.useMutation();
  const [busy, setBusy] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);

  async function onIssue() {
    if (!window.confirm(`📤 確定發出 ${doc.docNo}？發出後會自動入帳同鎖定文件。`)) return;
    setRowError(null);
    setBusy("issue");
    try {
      const res = await issueM.mutateAsync({ id: doc.id });
      await onChanged();
      if (res.journalEntryNo) {
        window.alert(`✅ ${doc.docNo} 已發出並入帳（分錄 #${res.journalEntryNo}）。`);
      } else if (res.alreadyIssued) {
        window.alert("ℹ️ 呢份文件之前已經發出咗。");
      }
    } catch (err) {
      setRowError(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  async function onVoid() {
    if (!window.confirm(`🚫 確定作廢 ${doc.docNo}？作廢後唔可以還原。`)) return;
    setRowError(null);
    setBusy("void");
    try {
      await voidM.mutateAsync({ id: doc.id });
      await onChanged();
    } catch (err) {
      setRowError(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  async function onPdf() {
    setRowError(null);
    setBusy("pdf");
    try {
      const res = await utils.client.tradeDocument.pdf.query({ id: doc.id });
      downloadBase64Pdf(res.filename, res.pdfBase64);
    } catch (err) {
      setRowError(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <tr className="border-b border-slate-100 align-top">
      <td className="px-4 py-2 font-mono text-xs">{doc.docNo}</td>
      <td className="px-4 py-2 text-xs">{DOC_TYPE_LABEL[doc.docType] ?? doc.docType}</td>
      <td className="px-4 py-2 text-xs text-slate-700">{doc.party?.name ?? "—"}</td>
      <td className="px-4 py-2 text-xs text-slate-500">{formatDate(doc.issueDate)}</td>
      <td className="px-4 py-2 text-xs text-slate-500">{doc.dueDate ? formatDate(doc.dueDate) : "—"}</td>
      <td className="px-4 py-2 font-mono text-xs font-semibold">{formatMoney(Number(doc.total))}</td>
      <td className="px-4 py-2">
        <StatusBadge
          label={DOC_STATUS_LABEL[doc.status] ?? doc.status}
          className={DOC_STATUS_CLASS[doc.status] ?? DOC_STATUS_CLASS.DRAFT}
        />
      </td>
      <td className="px-4 py-2">
        <div className="flex flex-wrap gap-1.5">
          {doc.status === "DRAFT" && (
            <Button
              variant="primary"
              size="sm"
              loading={busy === "issue"}
              disabled={busy !== null}
              onClick={onIssue}
              icon={<Icon name="send" size={14} />}
            >
              📤 發出
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            loading={busy === "pdf"}
            disabled={busy !== null}
            onClick={onPdf}
            icon={<Icon name="download" size={14} />}
          >
            📄 下載 PDF
          </Button>
          {isAdmin && doc.status !== "VOID" && (
            <Button
              variant="danger"
              size="sm"
              loading={busy === "void"}
              disabled={busy !== null}
              onClick={onVoid}
              icon={<Icon name="trash" size={14} />}
            >
              🚫 作廢
            </Button>
          )}
        </div>
        {rowError && <p className="mt-1 text-xs text-red-600">{rowError}</p>}
      </td>
    </tr>
  );
}

export function TradeDocumentsManager({ isAdmin }: { isAdmin: boolean }) {
  const partiesQ = trpc.education.party.list.useQuery();
  const [typeFilter, setTypeFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const docsQ = trpc.tradeDocument.list.useQuery({
    limit: 100,
    ...(typeFilter ? { docType: typeFilter as DocType } : {}),
    ...(statusFilter ? { status: statusFilter as "DRAFT" | "ISSUED" | "ACCEPTED" | "PAID" | "VOID" } : {}),
  });
  const createM = trpc.tradeDocument.create.useMutation();

  const [docType, setDocType] = useState<DocType>("QUOTE");
  const [partyId, setPartyId] = useState("");
  const [issueDate, setIssueDate] = useState(() => todayString());
  const [dueDate, setDueDate] = useState("");
  const [notes, setNotes] = useState("");
  const [revenueAccountCode, setRevenueAccountCode] = useState("4101");
  const [lines, setLines] = useState<LineRow[]>([{ description: "", qty: "1", unit: "", unitPrice: "" }]);
  const [instCount, setInstCount] = useState("");
  const [instFirstDue, setInstFirstDue] = useState("");
  const [instInterval, setInstInterval] = useState("1");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const parties = partiesQ.data?.parties ?? [];
  const docs = (docsQ.data?.documents ?? []) as DocRow[];
  const isStatement = docType === "STATEMENT";
  const supportsInstallments = docType === "QUOTE" || docType === "INVOICE";
  const needsLines = !isStatement;

  function updateLine(index: number, patch: Partial<LineRow>) {
    setLines((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  function addLine() {
    setLines((rows) => [...rows, { description: "", qty: "1", unit: "", unitPrice: "" }]);
  }

  function removeLine(index: number) {
    setLines((rows) => (rows.length <= 1 ? rows : rows.filter((_, i) => i !== index)));
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (!partyId) {
      setError("請揀對象（家長／客戶）");
      return;
    }
    if (!issueDate) {
      setError("請填發出日期");
      return;
    }
    const cleanLines = needsLines
      ? lines
          .filter((l) => l.description.trim() || l.unitPrice.trim())
          .map((l) => ({
            description: l.description.trim(),
            qty: l.qty.trim() || "1",
            unit: toNullable(l.unit),
            unitPrice: l.unitPrice.trim(),
          }))
      : [];
    if (needsLines && cleanLines.length === 0) {
      setError("最少要填一行明細");
      return;
    }
    if (needsLines && cleanLines.some((l) => !l.description || !l.unitPrice)) {
      setError("每行明細都要填描述同單價");
      return;
    }
    const useInstallments = supportsInstallments && instCount.trim() !== "";
    if (useInstallments) {
      const count = Number(instCount);
      if (!Number.isInteger(count) || count < 1 || count > 120) {
        setError("分期期數必須係 1–120 嘅整數");
        return;
      }
    }
    try {
      const res = await createM.mutateAsync({
        docType,
        partyId,
        issueDate,
        dueDate: toNullable(dueDate),
        lines: cleanLines,
        notes: toNullable(notes),
        ...(docType === "QUOTE" || docType === "INVOICE"
          ? { revenueAccountCode: toNullable(revenueAccountCode) }
          : {}),
        ...(useInstallments
          ? {
              installments: {
                count: Number(instCount),
                firstDueDate: toNullable(instFirstDue) ?? undefined,
                intervalMonths: Math.max(1, Number(instInterval) || 1),
              },
            }
          : {}),
      });
      const doc = res.document;
      setSuccess(`✅ 已建立 ${DOC_TYPE_LABEL[doc.docType] ?? doc.docType} ${doc.docNo}（${formatMoney(Number(doc.total))}），狀態：草稿`);
      setLines([{ description: "", qty: "1", unit: "", unitPrice: "" }]);
      setNotes("");
      setInstCount("");
      setInstFirstDue("");
      setInstInterval("1");
      await docsQ.refetch();
    } catch (err) {
      setError(friendlyError(err));
    }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={onSubmit} className={cardClass}>
        <h2 className="font-semibold text-slate-900">➕ 開新文件</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="📂 文件類型">
            <select className={inputClass} value={docType} onChange={(e) => setDocType(e.target.value as DocType)}>
              <option value="QUOTE">📄 報價單</option>
              <option value="INVOICE">🧾 發票</option>
              <option value="RECEIPT">💵 收據</option>
              <option value="STATEMENT">📊 月結對帳單</option>
            </select>
          </Field>
          <Field label="👤 對象（家長／客戶）*" className="lg:col-span-2">
            <select className={inputClass} value={partyId} onChange={(e) => setPartyId(e.target.value)} required>
              <option value="">— 請揀對象 —</option>
              {parties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.phone ? ` · ${p.phone}` : ""}
                </option>
              ))}
            </select>
          </Field>
          <Field label="📅 發出日期 *">
            <input className={inputClass} type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} required />
          </Field>
          <Field label="📅 到期日">
            <input className={inputClass} type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </Field>
          {(docType === "QUOTE" || docType === "INVOICE") && (
            <Field label="💳 收入科目" hint="預設 4101">
              <input className={inputClass} value={revenueAccountCode} onChange={(e) => setRevenueAccountCode(e.target.value)} placeholder="4101" />
            </Field>
          )}
        </div>

        {needsLines && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-600">🧾 明細行</span>
              <Button variant="secondary" size="sm" onClick={addLine} icon={<Icon name="plus" size={14} />}>
                ➕ 加一行
              </Button>
            </div>
            <div className="space-y-2">
              {lines.map((line, i) => (
                <div key={i} className="flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2">
                  <Field label="描述 *" className="min-w-[200px] flex-1">
                    <input
                      className={inputClass}
                      value={line.description}
                      onChange={(e) => updateLine(i, { description: e.target.value })}
                      placeholder="例如：中一數學補習班 12 月學費"
                    />
                  </Field>
                  <Field label="數量 *" className="w-24">
                    <input
                      className={inputClass}
                      inputMode="decimal"
                      value={line.qty}
                      onChange={(e) => updateLine(i, { qty: e.target.value })}
                      placeholder="1"
                    />
                  </Field>
                  <Field label="單位" className="w-24">
                    <input
                      className={inputClass}
                      value={line.unit}
                      onChange={(e) => updateLine(i, { unit: e.target.value })}
                      placeholder="堂"
                    />
                  </Field>
                  <Field label="單價（$）*" className="w-32">
                    <input
                      className={inputClass}
                      inputMode="decimal"
                      value={line.unitPrice}
                      onChange={(e) => updateLine(i, { unitPrice: e.target.value })}
                      placeholder="1200"
                    />
                  </Field>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={lines.length <= 1}
                    onClick={() => removeLine(i)}
                    icon={<Icon name="trash" size={14} />}
                  >
                    🗑️ 移除
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}

        {supportsInstallments && (
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="🗓️ 分期期數" hint="留空 = 唔分期">
              <input
                className={inputClass}
                type="number"
                min={1}
                max={120}
                value={instCount}
                onChange={(e) => setInstCount(e.target.value)}
                placeholder="例如：3"
              />
            </Field>
            <Field label="📅 首期到期日" hint="留空 = 發出日期">
              <input
                className={inputClass}
                type="date"
                value={instFirstDue}
                onChange={(e) => setInstFirstDue(e.target.value)}
                disabled={!instCount.trim()}
              />
            </Field>
            <Field label="⏱️ 每期間隔（月）">
              <input
                className={inputClass}
                type="number"
                min={1}
                max={12}
                value={instInterval}
                onChange={(e) => setInstInterval(e.target.value)}
                disabled={!instCount.trim()}
              />
            </Field>
          </div>
        )}

        <Field label="📝 備註">
          <textarea className={inputClass} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="例如：付款後請 WhatsApp 收據" />
        </Field>

        <ErrorNote message={error} />
        <SuccessNote message={success} />
        <Button type="submit" variant="primary" loading={createM.isPending} icon={<Icon name="save" size={16} />}>
          💾 建立文件（草稿）
        </Button>
        {parties.length === 0 && (
          <p className="text-xs text-slate-400">未有往來對象；新增學生時填家長資料就會自動建立。</p>
        )}
      </form>

      <div className={`${cardClass} overflow-hidden p-0`}>
        <div className="flex flex-wrap items-end justify-between gap-3 px-4 pt-4">
          <h2 className="font-semibold text-slate-900">📄 文件一覽（{docs.length}）</h2>
          <div className="flex flex-wrap gap-2">
            <Field label="🔎 類型" className="w-36">
              <select className={inputClass} value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
                <option value="">全部類型</option>
                <option value="QUOTE">📄 報價單</option>
                <option value="INVOICE">🧾 發票</option>
                <option value="RECEIPT">💵 收據</option>
                <option value="STATEMENT">📊 月結對帳單</option>
              </select>
            </Field>
            <Field label="🔎 狀態" className="w-36">
              <select className={inputClass} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="">全部狀態</option>
                <option value="DRAFT">📝 草稿</option>
                <option value="ISSUED">📤 已發出</option>
                <option value="ACCEPTED">✅ 已接受</option>
                <option value="PAID">💰 已付款</option>
                <option value="VOID">🚫 已作廢</option>
              </select>
            </Field>
          </div>
        </div>
        {docsQ.isLoading ? (
          <p className="px-4 py-6 text-sm text-slate-500">載入中…</p>
        ) : docsQ.error ? (
          <p className="px-4 py-6 text-sm text-red-600">{friendlyError(docsQ.error)}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50">
                  <th className={thClass}>文件號</th>
                  <th className={thClass}>類型</th>
                  <th className={thClass}>對象</th>
                  <th className={thClass}>發出日</th>
                  <th className={thClass}>到期日</th>
                  <th className={thClass}>總額</th>
                  <th className={thClass}>狀態</th>
                  <th className={thClass}>操作</th>
                </tr>
              </thead>
              <tbody>
                {docs.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                      仲未有文件，用上面表格開第一份啦。
                    </td>
                  </tr>
                ) : (
                  docs.map((doc) => (
                    <DocRowView
                      key={doc.id}
                      doc={doc}
                      isAdmin={isAdmin}
                      onChanged={async () => {
                        await docsQ.refetch();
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
