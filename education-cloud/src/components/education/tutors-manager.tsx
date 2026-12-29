"use client";

import { useState, type FormEvent } from "react";
import { trpc } from "@/lib/trpc/client";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/icons";
import { friendlyError } from "@/lib/display";
import {
  ErrorNote,
  Field,
  SuccessNote,
  cardClass,
  inputClass,
  thClass,
  toNullable,
} from "@/components/education/shared";

export function TutorsManager() {
  const q = trpc.education.tutor.list.useQuery();
  const createM = trpc.education.tutor.create.useMutation();

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [speciality, setSpeciality] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (!name.trim()) {
      setError("請填導師姓名");
      return;
    }
    try {
      const res = await createM.mutateAsync({
        name: name.trim(),
        phone: toNullable(phone),
        email: toNullable(email),
        speciality: toNullable(speciality),
      });
      setSuccess(`✅ 已新增導師 ${res.tutor.name}（${res.tutor.tutorNo}）`);
      setName("");
      setPhone("");
      setEmail("");
      setSpeciality("");
      await q.refetch();
    } catch (err) {
      setError(friendlyError(err));
    }
  }

  const tutors = q.data?.tutors ?? [];

  return (
    <div className="space-y-4">
      <form onSubmit={onSubmit} className={cardClass}>
        <h2 className="font-semibold text-slate-900">➕ 新增導師</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="🧑‍🏫 導師姓名 *">
            <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：黃老師" required />
          </Field>
          <Field label="📞 電話">
            <input className={inputClass} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="例如：9234 5678" />
          </Field>
          <Field label="✉️ 電郵">
            <input className={inputClass} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="tutor@example.com" />
          </Field>
          <Field label="🎯 專長科目">
            <input className={inputClass} value={speciality} onChange={(e) => setSpeciality(e.target.value)} placeholder="例如：數學、物理" />
          </Field>
        </div>
        <ErrorNote message={error} />
        <SuccessNote message={success} />
        <Button type="submit" variant="primary" loading={createM.isPending} icon={<Icon name="save" size={16} />}>
          💾 儲存導師資料
        </Button>
      </form>

      <div className={`${cardClass} overflow-hidden p-0`}>
        <h2 className="px-4 pt-4 font-semibold text-slate-900">🧑‍🏫 導師名單（{tutors.length}）</h2>
        {q.isLoading ? (
          <p className="px-4 py-6 text-sm text-slate-500">載入中…</p>
        ) : q.error ? (
          <p className="px-4 py-6 text-sm text-red-600">{friendlyError(q.error)}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50">
                  <th className={thClass}>編號</th>
                  <th className={thClass}>姓名</th>
                  <th className={thClass}>電話</th>
                  <th className={thClass}>電郵</th>
                  <th className={thClass}>專長科目</th>
                </tr>
              </thead>
              <tbody>
                {tutors.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                      仲未有導師，用上面表格新增第一位啦。
                    </td>
                  </tr>
                ) : (
                  tutors.map((t) => (
                    <tr key={t.id} className="border-b border-slate-100">
                      <td className="px-4 py-2 font-mono text-xs">{t.tutorNo}</td>
                      <td className="px-4 py-2 font-medium text-slate-900">{t.name}</td>
                      <td className="px-4 py-2 text-slate-600">{t.phone ?? "—"}</td>
                      <td className="px-4 py-2 text-slate-600">{t.email ?? "—"}</td>
                      <td className="px-4 py-2 text-slate-600">{t.speciality ?? "—"}</td>
                    </tr>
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
