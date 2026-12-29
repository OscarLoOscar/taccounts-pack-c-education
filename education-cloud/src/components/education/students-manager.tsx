"use client";

import { useState, type FormEvent } from "react";
import { trpc } from "@/lib/trpc/client";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/icons";
import { formatDate, friendlyError } from "@/lib/display";
import {
  ErrorNote,
  Field,
  SuccessNote,
  cardClass,
  inputClass,
  thClass,
  toNullable,
} from "@/components/education/shared";

export function StudentsManager() {
  const q = trpc.education.student.list.useQuery({});
  const createM = trpc.education.student.create.useMutation();

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [school, setSchool] = useState("");
  const [notes, setNotes] = useState("");
  const [guardianName, setGuardianName] = useState("");
  const [guardianPhone, setGuardianPhone] = useState("");
  const [guardianRelationship, setGuardianRelationship] = useState("");
  const [guardianEmail, setGuardianEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (!name.trim()) {
      setError("請填學生姓名");
      return;
    }
    try {
      const res = await createM.mutateAsync({
        name: name.trim(),
        phone: toNullable(phone),
        email: toNullable(email),
        school: toNullable(school),
        notes: toNullable(notes),
        guardian: guardianName.trim()
          ? {
              name: guardianName.trim(),
              phone: toNullable(guardianPhone),
              relationship: toNullable(guardianRelationship),
              email: toNullable(guardianEmail),
            }
          : null,
      });
      setSuccess(`✅ 已新增學生 ${res.student.name}（${res.student.studentNo}）`);
      setName("");
      setPhone("");
      setEmail("");
      setSchool("");
      setNotes("");
      setGuardianName("");
      setGuardianPhone("");
      setGuardianRelationship("");
      setGuardianEmail("");
      await q.refetch();
    } catch (err) {
      setError(friendlyError(err));
    }
  }

  const students = q.data?.students ?? [];

  return (
    <div className="space-y-4">
      <form onSubmit={onSubmit} className={cardClass}>
        <h2 className="font-semibold text-slate-900">➕ 新增學生</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="🎓 學生姓名 *">
            <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：陳小明" required />
          </Field>
          <Field label="📞 學生電話">
            <input className={inputClass} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="例如：9123 4567" />
          </Field>
          <Field label="✉️ 學生電郵">
            <input className={inputClass} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="student@example.com" />
          </Field>
          <Field label="🏫 就讀學校">
            <input className={inputClass} value={school} onChange={(e) => setSchool(e.target.value)} placeholder="例如：拔萃男書院" />
          </Field>
          <Field label="👨‍👩‍👧 家長姓名">
            <input className={inputClass} value={guardianName} onChange={(e) => setGuardianName(e.target.value)} placeholder="例如：陳太" />
          </Field>
          <Field label="📱 家長電話">
            <input className={inputClass} value={guardianPhone} onChange={(e) => setGuardianPhone(e.target.value)} placeholder="例如：9876 5432" />
          </Field>
          <Field label="🤝 同學生關係">
            <input className={inputClass} value={guardianRelationship} onChange={(e) => setGuardianRelationship(e.target.value)} placeholder="例如：媽媽" />
          </Field>
          <Field label="📧 家長電郵">
            <input className={inputClass} type="email" value={guardianEmail} onChange={(e) => setGuardianEmail(e.target.value)} placeholder="parent@example.com" />
          </Field>
          <Field label="📝 備註" className="sm:col-span-2 lg:col-span-3">
            <textarea className={inputClass} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="例如：對花生敏感、慣用 WhatsApp 聯絡" />
          </Field>
        </div>
        <ErrorNote message={error} />
        <SuccessNote message={success} />
        <Button type="submit" variant="primary" loading={createM.isPending} icon={<Icon name="save" size={16} />}>
          💾 儲存學生資料
        </Button>
      </form>

      <div className={`${cardClass} overflow-hidden p-0`}>
        <h2 className="px-4 pt-4 font-semibold text-slate-900">🎓 學生名單（{students.length}）</h2>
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
                  <th className={thClass}>家長</th>
                  <th className={thClass}>學生聯絡</th>
                  <th className={thClass}>學校</th>
                  <th className={thClass}>備註</th>
                  <th className={thClass}>登記日期</th>
                </tr>
              </thead>
              <tbody>
                {students.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                      仲未有位學生，用上面表格新增第一位啦。
                    </td>
                  </tr>
                ) : (
                  students.map((s) => {
                    const primary = s.guardians[0]?.guardian;
                    return (
                      <tr key={s.id} className="border-b border-slate-100">
                        <td className="px-4 py-2 font-mono text-xs">{s.studentNo}</td>
                        <td className="px-4 py-2">
                          <div className="font-medium text-slate-900">{s.name}</div>
                          {s.nameEn && <div className="text-xs text-slate-500">{s.nameEn}</div>}
                        </td>
                        <td className="px-4 py-2">
                          {primary ? (
                            <>
                              <div>{primary.name}</div>
                              <div className="text-xs text-slate-500">
                                {[s.guardians[0]?.relationship, primary.phone].filter(Boolean).join(" · ")}
                              </div>
                            </>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="px-4 py-2 text-xs text-slate-600">
                          {[s.phone, s.email].filter(Boolean).join(" · ") || "—"}
                        </td>
                        <td className="px-4 py-2 text-xs text-slate-600">{s.school ?? "—"}</td>
                        <td className="max-w-[220px] px-4 py-2 text-xs text-slate-600">{s.notes ?? "—"}</td>
                        <td className="px-4 py-2 text-xs text-slate-500">{formatDate(s.createdAt)}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
