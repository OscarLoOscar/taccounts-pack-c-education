"use client";

import { useState } from "react";
import { trpc } from "@/lib/trpc/client";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/icons";
import { friendlyError } from "@/lib/display";
import { ErrorNote, SuccessNote, downloadBase64Pdf, inputClass } from "@/components/education/shared";

function currentPeriod(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

/** T0 營商智庫報告 PDF 匯出（7 款報告） */
export function ReportPdfExport() {
  const typesQ = trpc.report.types.useQuery();
  const genM = trpc.report.generatePdf.useMutation();
  const [period, setPeriod] = useState(() => currentPeriod());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const types = typesQ.data?.types ?? [];

  async function generate(type: (typeof types)[number]["type"], title: string) {
    setError(null);
    setSuccess(null);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
      setError("期間格式要係 YYYY-MM，例如 2026-12");
      return;
    }
    setBusy(type);
    try {
      const res = await genM.mutateAsync({ type, period });
      downloadBase64Pdf(res.filename, res.pdfBase64);
      setSuccess(`✅ 已匯出「${title}」PDF（${period}）：${res.filename}`);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="font-semibold text-slate-900">📄 匯出報告 PDF</h2>
        <label className="block w-44 space-y-1">
          <span className="text-xs font-medium text-slate-600">🗓️ 報告期間（YYYY-MM）</span>
          <input
            className={inputClass}
            type="month"
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
          />
        </label>
      </div>
      <ErrorNote message={error} />
      <SuccessNote message={success} />
      {typesQ.isLoading ? (
        <p className="text-sm text-slate-500">載入中…</p>
      ) : typesQ.error ? (
        <p className="text-sm text-red-600">{friendlyError(typesQ.error)}</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {types.map((t) => (
            <div key={t.type} className="flex flex-col justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div>
                <div className="text-sm font-medium text-slate-900">📊 {t.title}</div>
                <div className="text-xs text-slate-500">{t.subtitle}</div>
                <div className="mt-0.5 text-[11px] text-slate-400">{t.ecst}</div>
              </div>
              <Button
                variant="secondary"
                size="sm"
                loading={busy === t.type}
                disabled={busy !== null}
                onClick={() => generate(t.type, t.title)}
                icon={<Icon name="download" size={14} />}
              >
                📄 下載 PDF
              </Button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
