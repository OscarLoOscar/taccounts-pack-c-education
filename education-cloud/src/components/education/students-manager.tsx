"use client";

import { Fragment, useState, type FormEvent } from "react";
import { trpc } from "@/lib/trpc/client";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/icons";
import { formatDate, friendlyError } from "@/lib/display";
import {
  ErrorNote,
  Field,
  STUDENT_STATUS_CLASS,
  STUDENT_STATUS_LABEL,
  StatusBadge,
  SuccessNote,
  cardClass,
  inputClass,
  thClass,
  toNullable,
} from "@/components/education/shared";
import { AccessTokenPanel, type AccessTokenRow } from "@/components/education/access-token-panel";

type GuardianRow = {
  id: string;
  name: string;
  phone: string | null;
  whatsappPhone: string | null;
  email: string | null;
  relationship: string | null;
  notes: string | null;
};

type StudentGuardianLink = {
  id: string;
  relationship: string | null;
  isPrimary: boolean;
  guardian: GuardianRow;
};

type StudentRow = {
  id: string;
  studentNo: string;
  name: string;
  nameEn: string | null;
  dateOfBirth: Date | string | null;
  school: string | null;
  phone: string | null;
  email: string | null;
  notes: string | null;
  status: string;
  createdAt: Date | string;
  guardians: StudentGuardianLink[];
};

type ExistingGuardian = GuardianRow & {
  students: Array<{ student: { id: string; studentNo: string; name: string } }>;
};

function dobString(value: Date | string | null): string {
  if (!value) return "";
  return formatDate(value);
}

function GuardianTokenPanel({ guardianId }: { guardianId: string }) {
  const tokensQ = trpc.education.parentToken.list.useQuery({ guardianId });
  const createM = trpc.education.parentToken.create.useMutation();
  const revokeM = trpc.education.parentToken.revoke.useMutation();
  return (
    <AccessTokenPanel
      entityName="家長"
      tokens={(tokensQ.data?.tokens ?? []) as unknown as AccessTokenRow[]}
      loading={tokensQ.isLoading}
      loadError={tokensQ.error ? friendlyError(tokensQ.error) : null}
      onRefresh={async () => {
        await tokensQ.refetch();
      }}
      onCreate={async (input) => {
        const res = await createM.mutateAsync({ guardianId, ...input });
        return { path: res.token.path };
      }}
      onRevoke={async (tokenId) => {
        await revokeM.mutateAsync({ tokenId });
      }}
    />
  );
}

function StudentEditPanel({
  student,
  allGuardians,
  onChanged,
  onClose,
}: {
  student: StudentRow;
  allGuardians: ExistingGuardian[];
  onChanged: () => Promise<void>;
  onClose: () => void;
}) {
  const updateM = trpc.education.student.update.useMutation();
  const deleteM = trpc.education.student.delete.useMutation();
  const createGuardianM = trpc.education.guardian.create.useMutation();
  const updateGuardianM = trpc.education.guardian.update.useMutation();
  const linkM = trpc.education.guardian.link.useMutation();
  const unlinkM = trpc.education.guardian.unlink.useMutation();
  const setPrimaryM = trpc.education.guardian.setPrimary.useMutation();

  const [name, setName] = useState(student.name);
  const [nameEn, setNameEn] = useState(student.nameEn ?? "");
  const [dob, setDob] = useState(() => dobString(student.dateOfBirth));
  const [status, setStatus] = useState(student.status || "active");
  const [school, setSchool] = useState(student.school ?? "");
  const [phone, setPhone] = useState(student.phone ?? "");
  const [email, setEmail] = useState(student.email ?? "");
  const [notes, setNotes] = useState(student.notes ?? "");

  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // 新增家長
  const [gName, setGName] = useState("");
  const [gPhone, setGPhone] = useState("");
  const [gWhatsapp, setGWhatsapp] = useState("");
  const [gEmail, setGEmail] = useState("");
  const [gRelation, setGRelation] = useState("");
  const [gNotes, setGNotes] = useState("");
  const [gPrimary, setGPrimary] = useState(false);

  // 連結現有家長
  const [linkGuardianId, setLinkGuardianId] = useState("");
  const [linkRelation, setLinkRelation] = useState("");
  const [linkPrimary, setLinkPrimary] = useState(false);

  // 編輯家長
  const [editingGuardianId, setEditingGuardianId] = useState<string | null>(null);
  // 家長 Portal 連結面板
  const [tokenGuardianId, setTokenGuardianId] = useState<string | null>(null);
  const [egName, setEgName] = useState("");
  const [egPhone, setEgPhone] = useState("");
  const [egWhatsapp, setEgWhatsapp] = useState("");
  const [egEmail, setEgEmail] = useState("");
  const [egRelation, setEgRelation] = useState("");
  const [egNotes, setEgNotes] = useState("");

  const linkedIds = new Set(student.guardians.map((g) => g.guardian.id));
  const unlinkedGuardians = allGuardians.filter((g) => !linkedIds.has(g.id));

  async function run(label: string, fn: () => Promise<string>) {
    setError(null);
    setSuccess(null);
    setBusy(label);
    try {
      const msg = await fn();
      setSuccess(msg);
      await onChanged();
      return true;
    } catch (err) {
      setError(friendlyError(err));
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function onSave(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError("請填學生姓名");
      return;
    }
    await run("student", async () => {
      const res = await updateM.mutateAsync({
        id: student.id,
        name: name.trim(),
        nameEn: toNullable(nameEn),
        dateOfBirth: toNullable(dob),
        status: status as "active" | "inactive" | "graduated",
        school: toNullable(school),
        phone: toNullable(phone),
        email: toNullable(email),
        notes: toNullable(notes),
      });
      return `✅ 已更新學生 ${res.student.name}（${res.student.studentNo}）`;
    });
  }

  async function onDelete() {
    const ok = window.confirm(
      `🗑️ 確定刪除學生 ${student.name}（${student.studentNo}）？學生嘅家長連結會一齊移除（家長本身保留）。`,
    );
    if (!ok) return;
    const done = await run("delete", async () => {
      await deleteM.mutateAsync({ id: student.id });
      return `🗑️ 已刪除學生 ${student.name}`;
    });
    if (done) onClose();
  }

  async function onCreateGuardian(e: FormEvent) {
    e.preventDefault();
    if (!gName.trim()) {
      setError("請填家長姓名");
      return;
    }
    const ok = await run("createGuardian", async () => {
      await createGuardianM.mutateAsync({
        name: gName.trim(),
        phone: toNullable(gPhone),
        whatsappPhone: toNullable(gWhatsapp),
        email: toNullable(gEmail),
        relationship: toNullable(gRelation),
        notes: toNullable(gNotes),
        studentId: student.id,
        isPrimary: gPrimary,
      });
      return `✅ 已新增家長 ${gName.trim()} 並連結到 ${student.name}`;
    });
    if (ok) {
      setGName("");
      setGPhone("");
      setGWhatsapp("");
      setGEmail("");
      setGRelation("");
      setGNotes("");
      setGPrimary(false);
    }
  }

  async function onLinkGuardian(e: FormEvent) {
    e.preventDefault();
    if (!linkGuardianId) {
      setError("請揀一位現有家長");
      return;
    }
    const guardian = allGuardians.find((g) => g.id === linkGuardianId);
    const ok = await run("link", async () => {
      await linkM.mutateAsync({
        studentId: student.id,
        guardianId: linkGuardianId,
        relationship: toNullable(linkRelation),
        isPrimary: linkPrimary,
      });
      return `🔗 已連結家長 ${guardian?.name ?? ""} 到 ${student.name}`;
    });
    if (ok) {
      setLinkGuardianId("");
      setLinkRelation("");
      setLinkPrimary(false);
    }
  }

  function startEditGuardian(g: GuardianRow, relationship: string | null) {
    setEditingGuardianId(g.id);
    setEgName(g.name);
    setEgPhone(g.phone ?? "");
    setEgWhatsapp(g.whatsappPhone ?? "");
    setEgEmail(g.email ?? "");
    setEgRelation(relationship ?? g.relationship ?? "");
    setEgNotes(g.notes ?? "");
  }

  async function onSaveGuardian(e: FormEvent) {
    e.preventDefault();
    if (!editingGuardianId) return;
    if (!egName.trim()) {
      setError("請填家長姓名");
      return;
    }
    const ok = await run("updateGuardian", async () => {
      await updateGuardianM.mutateAsync({
        id: editingGuardianId,
        name: egName.trim(),
        phone: toNullable(egPhone),
        whatsappPhone: toNullable(egWhatsapp),
        email: toNullable(egEmail),
        relationship: toNullable(egRelation),
        notes: toNullable(egNotes),
      });
      return `✅ 已更新家長 ${egName.trim()}`;
    });
    if (ok) setEditingGuardianId(null);
  }

  async function onUnlink(g: GuardianRow) {
    if (!window.confirm(`✂️ 確定解除家長 ${g.name} 同 ${student.name} 嘅連結？（家長資料會保留）`)) return;
    await run("unlink", async () => {
      await unlinkM.mutateAsync({ studentId: student.id, guardianId: g.id });
      return `✂️ 已解除 ${g.name} 同 ${student.name} 嘅連結`;
    });
  }

  async function onSetPrimary(g: GuardianRow) {
    await run("setPrimary", async () => {
      await setPrimaryM.mutateAsync({ studentId: student.id, guardianId: g.id });
      return `⭐ 已設 ${g.name} 為 ${student.name} 嘅主要家長`;
    });
  }

  return (
    <div className="space-y-4 rounded-xl border border-blue-200 bg-blue-50/40 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-slate-900">
          ✏️ 編輯學生：{student.name}（{student.studentNo}）
        </h3>
        <Button variant="ghost" size="sm" onClick={onClose} icon={<Icon name="x" size={14} />}>
          ✖️ 收埋
        </Button>
      </div>

      <form onSubmit={onSave} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="🎓 學生姓名 *">
            <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required />
          </Field>
          <Field label="🔤 英文姓名">
            <input
              className={inputClass}
              value={nameEn}
              onChange={(e) => setNameEn(e.target.value)}
              placeholder="例如：Chan Siu Ming"
            />
          </Field>
          <Field label="🎂 出生日期">
            <input className={inputClass} type="date" value={dob} onChange={(e) => setDob(e.target.value)} />
          </Field>
          <Field label="📌 學生狀態">
            <select className={inputClass} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="active">🟢 在讀</option>
              <option value="inactive">⏸️ 停用</option>
              <option value="graduated">🎓 已畢業</option>
            </select>
          </Field>
          <Field label="📞 電話">
            <input className={inputClass} value={phone} onChange={(e) => setPhone(e.target.value)} />
          </Field>
          <Field label="✉️ 電郵">
            <input className={inputClass} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="🏫 就讀學校">
            <input className={inputClass} value={school} onChange={(e) => setSchool(e.target.value)} />
          </Field>
          <Field label="📝 備註">
            <input className={inputClass} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>
        {error && <ErrorNote message={error} />}
        {success && <SuccessNote message={success} />}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="primary" loading={busy === "student"} disabled={busy !== null} icon={<Icon name="save" size={16} />}>
            💾 儲存學生資料
          </Button>
          <Button type="button" variant="danger" loading={busy === "delete"} disabled={busy !== null} onClick={onDelete} icon={<Icon name="trash" size={16} />}>
            🗑️ 刪除學生
          </Button>
        </div>
      </form>

      <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-3">
        <h4 className="text-sm font-semibold text-slate-900">👨‍👩‍👧 家長連結（{student.guardians.length}）</h4>
        {student.guardians.length === 0 ? (
          <p className="text-xs text-slate-400">未連結任何家長。</p>
        ) : (
          <div className="space-y-2">
            {student.guardians.map((link) => {
              const g = link.guardian;
              const isEditing = editingGuardianId === g.id;
              return (
                <div
                  key={link.id}
                  data-testid="student-guardian-row"
                  data-guardian-id={g.id}
                  className="rounded-lg border border-slate-200 bg-slate-50 p-2 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-slate-900">{g.name}</span>
                    {link.isPrimary && (
                      <StatusBadge label="⭐ 主要家長" className="border-amber-200 bg-amber-50 text-amber-700" />
                    )}
                    {(link.relationship ?? g.relationship) && (
                      <span className="text-slate-500">🤝 {link.relationship ?? g.relationship}</span>
                    )}
                    {g.phone && <span className="text-slate-600">📞 {g.phone}</span>}
                    {g.whatsappPhone && <span className="text-slate-600">💬 WhatsApp {g.whatsappPhone}</span>}
                    {g.email && <span className="text-slate-600">✉️ {g.email}</span>}
                    {g.notes && <span className="text-slate-500">📝 {g.notes}</span>}
                    <span className="ml-auto flex flex-wrap gap-1">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy !== null}
                        onClick={() => setTokenGuardianId(tokenGuardianId === g.id ? null : g.id)}
                        data-testid="guardian-link-btn"
                      >
                        🔗 家長連結
                      </Button>
                      {!link.isPrimary && (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy !== null}
                          loading={busy === "setPrimary"}
                          onClick={() => onSetPrimary(g)}
                        >
                          ⭐ 設為主要
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy !== null}
                        onClick={() => (isEditing ? setEditingGuardianId(null) : startEditGuardian(g, link.relationship))}
                      >
                        ✏️ 編輯家長
                      </Button>
                      <Button variant="danger" size="sm" disabled={busy !== null} onClick={() => onUnlink(g)}>
                        ✂️ 解除連結
                      </Button>
                    </span>
                  </div>
                  {tokenGuardianId === g.id && <GuardianTokenPanel guardianId={g.id} />}
                  {isEditing && (
                    <form onSubmit={onSaveGuardian} className="mt-2 space-y-2 rounded-lg border border-blue-200 bg-blue-50/50 p-2">
                      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        <Field label="👤 家長姓名 *">
                          <input className={inputClass} value={egName} onChange={(e) => setEgName(e.target.value)} required />
                        </Field>
                        <Field label="📞 電話">
                          <input className={inputClass} value={egPhone} onChange={(e) => setEgPhone(e.target.value)} />
                        </Field>
                        <Field label="💬 WhatsApp">
                          <input className={inputClass} value={egWhatsapp} onChange={(e) => setEgWhatsapp(e.target.value)} />
                        </Field>
                        <Field label="✉️ 電郵">
                          <input className={inputClass} type="email" value={egEmail} onChange={(e) => setEgEmail(e.target.value)} />
                        </Field>
                        <Field label="🤝 關係">
                          <input className={inputClass} value={egRelation} onChange={(e) => setEgRelation(e.target.value)} />
                        </Field>
                        <Field label="📝 備註">
                          <input className={inputClass} value={egNotes} onChange={(e) => setEgNotes(e.target.value)} />
                        </Field>
                      </div>
                      <div className="flex gap-2">
                        <Button type="submit" variant="primary" size="sm" loading={busy === "updateGuardian"} disabled={busy !== null} icon={<Icon name="save" size={14} />}>
                          💾 儲存家長
                        </Button>
                        <Button type="button" variant="secondary" size="sm" onClick={() => setEditingGuardianId(null)}>
                          ✖️ 取消
                        </Button>
                      </div>
                    </form>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="grid gap-3 lg:grid-cols-2">
          <form onSubmit={onCreateGuardian} className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-2">
            <h5 className="text-xs font-semibold text-slate-700">➕ 新增家長並連結</h5>
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="👤 家長姓名 *">
                <input className={inputClass} value={gName} onChange={(e) => setGName(e.target.value)} required />
              </Field>
              <Field label="🤝 關係">
                <input className={inputClass} value={gRelation} onChange={(e) => setGRelation(e.target.value)} placeholder="例如：媽媽" />
              </Field>
              <Field label="📞 電話">
                <input className={inputClass} value={gPhone} onChange={(e) => setGPhone(e.target.value)} />
              </Field>
              <Field label="💬 WhatsApp">
                <input className={inputClass} value={gWhatsapp} onChange={(e) => setGWhatsapp(e.target.value)} />
              </Field>
              <Field label="✉️ 電郵">
                <input className={inputClass} type="email" value={gEmail} onChange={(e) => setGEmail(e.target.value)} />
              </Field>
              <Field label="📝 備註">
                <input className={inputClass} value={gNotes} onChange={(e) => setGNotes(e.target.value)} />
              </Field>
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-600">
              <input type="checkbox" checked={gPrimary} onChange={(e) => setGPrimary(e.target.checked)} />
              ⭐ 設為主要家長
            </label>
            <Button type="submit" variant="secondary" size="sm" loading={busy === "createGuardian"} disabled={busy !== null} icon={<Icon name="plus" size={14} />}>
              ➕ 新增家長
            </Button>
          </form>

          <form onSubmit={onLinkGuardian} className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-2">
            <h5 className="text-xs font-semibold text-slate-700">🔗 連結現有家長</h5>
            <Field label="👤 揀家長">
              <select className={inputClass} value={linkGuardianId} onChange={(e) => setLinkGuardianId(e.target.value)}>
                <option value="">— 請揀家長 —</option>
                {unlinkedGuardians.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                    {g.phone ? ` · ${g.phone}` : ""}
                    {g.students.length > 0 ? `（已有 ${g.students.length} 位學生）` : ""}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="🤝 關係（留空跟家長設定）">
              <input className={inputClass} value={linkRelation} onChange={(e) => setLinkRelation(e.target.value)} placeholder="例如：爸爸" />
            </Field>
            <label className="flex items-center gap-2 text-xs text-slate-600">
              <input type="checkbox" checked={linkPrimary} onChange={(e) => setLinkPrimary(e.target.checked)} />
              ⭐ 設為主要家長
            </label>
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              loading={busy === "link"}
              disabled={busy !== null || unlinkedGuardians.length === 0}
              icon={<Icon name="link" size={14} />}
            >
              🔗 連結家長
            </Button>
          </form>
        </div>
      </div>
    </div>
  );
}

export function StudentsManager() {
  const q = trpc.education.student.list.useQuery({});
  const guardiansQ = trpc.education.guardian.list.useQuery();
  const createM = trpc.education.student.create.useMutation();

  const [name, setName] = useState("");
  const [nameEn, setNameEn] = useState("");
  const [dob, setDob] = useState("");
  const [status, setStatus] = useState("active");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [school, setSchool] = useState("");
  const [notes, setNotes] = useState("");
  const [guardianName, setGuardianName] = useState("");
  const [guardianPhone, setGuardianPhone] = useState("");
  const [guardianWhatsapp, setGuardianWhatsapp] = useState("");
  const [guardianRelationship, setGuardianRelationship] = useState("");
  const [guardianEmail, setGuardianEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  async function refetchAll() {
    await Promise.all([q.refetch(), guardiansQ.refetch()]);
  }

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
        nameEn: toNullable(nameEn),
        dateOfBirth: toNullable(dob),
        status: status as "active" | "inactive" | "graduated",
        phone: toNullable(phone),
        email: toNullable(email),
        school: toNullable(school),
        notes: toNullable(notes),
        guardian: guardianName.trim()
          ? {
              name: guardianName.trim(),
              phone: toNullable(guardianPhone),
              whatsappPhone: toNullable(guardianWhatsapp),
              relationship: toNullable(guardianRelationship),
              email: toNullable(guardianEmail),
            }
          : null,
      });
      setSuccess(`✅ 已新增學生 ${res.student.name}（${res.student.studentNo}）`);
      setName("");
      setNameEn("");
      setDob("");
      setStatus("active");
      setPhone("");
      setEmail("");
      setSchool("");
      setNotes("");
      setGuardianName("");
      setGuardianPhone("");
      setGuardianWhatsapp("");
      setGuardianRelationship("");
      setGuardianEmail("");
      await refetchAll();
    } catch (err) {
      setError(friendlyError(err));
    }
  }

  const students = (q.data?.students ?? []) as unknown as StudentRow[];
  const allGuardians = (guardiansQ.data?.guardians ?? []) as unknown as ExistingGuardian[];

  return (
    <div className="space-y-4">
      <form onSubmit={onSubmit} className={cardClass}>
        <h2 className="font-semibold text-slate-900">➕ 新增學生</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="🎓 學生姓名 *">
            <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：陳小明" required />
          </Field>
          <Field label="🔤 英文姓名">
            <input className={inputClass} value={nameEn} onChange={(e) => setNameEn(e.target.value)} placeholder="例如：Chan Siu Ming" />
          </Field>
          <Field label="🎂 出生日期">
            <input className={inputClass} type="date" value={dob} onChange={(e) => setDob(e.target.value)} />
          </Field>
          <Field label="📌 學生狀態">
            <select className={inputClass} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="active">🟢 在讀</option>
              <option value="inactive">⏸️ 停用</option>
              <option value="graduated">🎓 已畢業</option>
            </select>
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
          <Field label="📞 家長電話">
            <input className={inputClass} value={guardianPhone} onChange={(e) => setGuardianPhone(e.target.value)} placeholder="例如：9876 5432" />
          </Field>
          <Field label="💬 家長 WhatsApp">
            <input className={inputClass} value={guardianWhatsapp} onChange={(e) => setGuardianWhatsapp(e.target.value)} placeholder="例如：9876 5432" />
          </Field>
          <Field label="🤝 同學生關係">
            <input className={inputClass} value={guardianRelationship} onChange={(e) => setGuardianRelationship(e.target.value)} placeholder="例如：媽媽" />
          </Field>
          <Field label="📧 家長電郵">
            <input className={inputClass} type="email" value={guardianEmail} onChange={(e) => setGuardianEmail(e.target.value)} placeholder="parent@example.com" />
          </Field>
          <Field label="📝 備註" className="sm:col-span-2 lg:col-span-4">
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
                  <th className={thClass}>狀態</th>
                  <th className={thClass}>家長</th>
                  <th className={thClass}>學生聯絡</th>
                  <th className={thClass}>學校／出生日期</th>
                  <th className={thClass}>備註</th>
                  <th className={thClass}>操作</th>
                </tr>
              </thead>
              <tbody>
                {students.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                      仲未有位學生，用上面表格新增第一位啦。
                    </td>
                  </tr>
                ) : (
                  students.map((s) => {
                    const primaryLink = s.guardians.find((g) => g.isPrimary) ?? s.guardians[0];
                    const primary = primaryLink?.guardian;
                    const isEditing = editingId === s.id;
                    return (
                      <Fragment key={s.id}>
                        <tr className="border-b border-slate-100">
                          <td className="px-4 py-2 font-mono text-xs">{s.studentNo}</td>
                          <td className="px-4 py-2">
                            <div className="font-medium text-slate-900">{s.name}</div>
                            {s.nameEn && <div className="text-xs text-slate-500">{s.nameEn}</div>}
                          </td>
                          <td className="px-4 py-2">
                            <StatusBadge
                              label={STUDENT_STATUS_LABEL[s.status] ?? s.status}
                              className={STUDENT_STATUS_CLASS[s.status] ?? STUDENT_STATUS_CLASS.inactive}
                            />
                          </td>
                          <td className="px-4 py-2">
                            {primary ? (
                              <>
                                <div>
                                  {primary.name}
                                  {s.guardians.length > 1 && (
                                    <span className="ml-1 text-[11px] text-slate-400">＋{s.guardians.length - 1}</span>
                                  )}
                                </div>
                                <div className="text-xs text-slate-500">
                                  {[primaryLink?.relationship ?? primary.relationship, primary.phone].filter(Boolean).join(" · ")}
                                </div>
                                {(primary.whatsappPhone || primary.notes) && (
                                  <div className="text-xs text-slate-500">
                                    {primary.whatsappPhone && <span>📞 WhatsApp {primary.whatsappPhone}</span>}
                                    {primary.whatsappPhone && primary.notes ? " · " : ""}
                                    {primary.notes && <span>📝 {primary.notes}</span>}
                                  </div>
                                )}
                              </>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-4 py-2 text-xs text-slate-600">
                            {[s.phone, s.email].filter(Boolean).join(" · ") || "—"}
                          </td>
                          <td className="px-4 py-2 text-xs text-slate-600">
                            <div>{s.school ?? "—"}</div>
                            {s.dateOfBirth && <div className="text-slate-400">🎂 {formatDate(s.dateOfBirth)}</div>}
                          </td>
                          <td className="max-w-[220px] px-4 py-2 text-xs text-slate-600">{s.notes ?? "—"}</td>
                          <td className="px-4 py-2">
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => setEditingId(isEditing ? null : s.id)}
                              icon={<Icon name="pen" size={14} />}
                            >
                              ✏️ 編輯
                            </Button>
                          </td>
                        </tr>
                        {isEditing && (
                          <tr className="border-b border-slate-100">
                            <td colSpan={8} className="px-4 py-3">
                              <StudentEditPanel
                                student={s}
                                allGuardians={allGuardians}
                                onChanged={refetchAll}
                                onClose={() => setEditingId(null)}
                              />
                            </td>
                          </tr>
                        )}
                      </Fragment>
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
