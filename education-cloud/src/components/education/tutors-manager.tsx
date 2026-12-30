"use client";

import { Fragment, useState, type FormEvent } from "react";
import { trpc } from "@/lib/trpc/client";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/icons";
import { friendlyError } from "@/lib/display";
import {
  ErrorNote,
  Field,
  StatusBadge,
  SuccessNote,
  activeStatusClass,
  activeStatusLabel,
  cardClass,
  inputClass,
  thClass,
  toNullable,
} from "@/components/education/shared";
import { AccessTokenPanel, type AccessTokenRow } from "@/components/education/access-token-panel";

function TutorTokenPanel({ tutorId }: { tutorId: string }) {
  const tokensQ = trpc.education.tutorToken.list.useQuery({ tutorId });
  const createM = trpc.education.tutorToken.create.useMutation();
  const revokeM = trpc.education.tutorToken.revoke.useMutation();
  return (
    <AccessTokenPanel
      entityName="導師"
      tokens={(tokensQ.data?.tokens ?? []) as unknown as AccessTokenRow[]}
      loading={tokensQ.isLoading}
      loadError={tokensQ.error ? friendlyError(tokensQ.error) : null}
      onRefresh={async () => {
        await tokensQ.refetch();
      }}
      onCreate={async (input) => {
        const res = await createM.mutateAsync({ tutorId, ...input });
        return { path: res.token.path };
      }}
      onRevoke={async (tokenId) => {
        await revokeM.mutateAsync({ tokenId });
      }}
    />
  );
}

type TutorRow = {
  id: string;
  tutorNo: string;
  name: string;
  phone: string | null;
  email: string | null;
  speciality: string | null;
  status: string;
  _count: { classes: number };
};

function TutorEditRow({
  tutor,
  onChanged,
  onClose,
}: {
  tutor: TutorRow;
  onChanged: () => Promise<void>;
  onClose: () => void;
}) {
  const updateM = trpc.education.tutor.update.useMutation();
  const deleteM = trpc.education.tutor.delete.useMutation();
  const [name, setName] = useState(tutor.name);
  const [phone, setPhone] = useState(tutor.phone ?? "");
  const [email, setEmail] = useState(tutor.email ?? "");
  const [speciality, setSpeciality] = useState(tutor.speciality ?? "");
  const [status, setStatus] = useState(tutor.status || "active");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (!name.trim()) {
      setError("請填導師姓名");
      return;
    }
    setBusy("save");
    try {
      const res = await updateM.mutateAsync({
        id: tutor.id,
        name: name.trim(),
        phone: toNullable(phone),
        email: toNullable(email),
        speciality: toNullable(speciality),
        status: status as "active" | "inactive",
      });
      setSuccess(`✅ 已更新導師 ${res.tutor.name}（${res.tutor.tutorNo}）`);
      await onChanged();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  async function onDelete() {
    const ok = window.confirm(`🗑️ 確定刪除導師 ${tutor.name}（${tutor.tutorNo}）？`);
    if (!ok) return;
    setError(null);
    setSuccess(null);
    setBusy("delete");
    try {
      await deleteM.mutateAsync({ id: tutor.id });
      await onChanged();
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <form onSubmit={onSave} className="space-y-3 rounded-xl border border-blue-200 bg-blue-50/40 p-4">
      <h3 className="font-semibold text-slate-900">
        ✏️ 編輯導師：{tutor.name}（{tutor.tutorNo}）
      </h3>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Field label="🧑‍🏫 導師姓名 *">
          <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required />
        </Field>
        <Field label="📞 電話">
          <input className={inputClass} value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
        <Field label="✉️ 電郵">
          <input className={inputClass} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="🎯 專長科目">
          <input className={inputClass} value={speciality} onChange={(e) => setSpeciality(e.target.value)} />
        </Field>
        <Field label="📌 狀態">
          <select className={inputClass} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="active">🟢 生效中</option>
            <option value="inactive">⏸️ 已停用</option>
          </select>
        </Field>
      </div>
      {error && <ErrorNote message={error} />}
      {success && <SuccessNote message={success} />}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" size="sm" loading={busy === "save"} disabled={busy !== null} icon={<Icon name="save" size={14} />}>
          💾 儲存導師資料
        </Button>
        <Button type="button" variant="danger" size="sm" loading={busy === "delete"} disabled={busy !== null} onClick={onDelete} icon={<Icon name="trash" size={14} />}>
          🗑️ 刪除導師
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          ✖️ 收埋
        </Button>
      </div>
    </form>
  );
}

export function TutorsManager() {
  const q = trpc.education.tutor.list.useQuery();
  const createM = trpc.education.tutor.create.useMutation();

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [speciality, setSpeciality] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [tokenTutorId, setTokenTutorId] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);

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

  const tutors = (q.data?.tutors ?? []) as unknown as TutorRow[];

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
        {listError && <div className="px-4 pt-2"><ErrorNote message={listError} /></div>}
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
                  <th className={thClass}>狀態</th>
                  <th className={thClass}>電話</th>
                  <th className={thClass}>電郵</th>
                  <th className={thClass}>專長科目</th>
                  <th className={thClass}>班別</th>
                  <th className={thClass}>操作</th>
                </tr>
              </thead>
              <tbody>
                {tutors.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                      仲未有導師，用上面表格新增第一位啦。
                    </td>
                  </tr>
                ) : (
                  tutors.map((t) => (
                    <Fragment key={t.id}>
                      <tr className="border-b border-slate-100">
                        <td className="px-4 py-2 font-mono text-xs">{t.tutorNo}</td>
                        <td className="px-4 py-2 font-medium text-slate-900">{t.name}</td>
                        <td className="px-4 py-2">
                          <StatusBadge label={activeStatusLabel(t.status)} className={activeStatusClass(t.status)} />
                        </td>
                        <td className="px-4 py-2 text-slate-600">{t.phone ?? "—"}</td>
                        <td className="px-4 py-2 text-slate-600">{t.email ?? "—"}</td>
                        <td className="px-4 py-2 text-slate-600">{t.speciality ?? "—"}</td>
                        <td className="px-4 py-2 text-xs text-slate-600">{t._count.classes} 班</td>
                        <td className="px-4 py-2">
                          <div className="flex flex-wrap gap-1.5">
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => setEditingId(editingId === t.id ? null : t.id)}
                              icon={<Icon name="pen" size={14} />}
                            >
                              ✏️ 編輯
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => setTokenTutorId(tokenTutorId === t.id ? null : t.id)}
                              data-testid="tutor-link-btn"
                            >
                              🔗 導師連結
                            </Button>
                          </div>
                        </td>
                      </tr>
                      {tokenTutorId === t.id && (
                        <tr className="border-b border-slate-100">
                          <td colSpan={8} className="px-4 py-3">
                            <TutorTokenPanel tutorId={t.id} />
                          </td>
                        </tr>
                      )}
                      {editingId === t.id && (
                        <tr className="border-b border-slate-100">
                          <td colSpan={8} className="px-4 py-3">
                            <TutorEditRow
                              tutor={t}
                              onChanged={async () => {
                                setListError(null);
                                try {
                                  await q.refetch();
                                } catch (err) {
                                  setListError(friendlyError(err));
                                }
                              }}
                              onClose={() => setEditingId(null)}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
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
