"use client";

import { Fragment, useState, type FormEvent } from "react";
import { trpc } from "@/lib/trpc/client";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/icons";
import { formatDate, formatDateTime, friendlyError } from "@/lib/display";
import {
  ErrorNote,
  Field,
  StatusBadge,
  SuccessNote,
  cardClass,
  inputClass,
  thClass,
  toNullable,
} from "@/components/education/shared";

function todayString(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

type BookingRow = {
  id: string;
  bookingNo: string;
  studentName: string;
  phone: string;
  email: string | null;
  courseId: string | null;
  courseCode: string | null;
  courseName: string | null;
  preferredDate: string | null;
  preferredTime: string | null;
  status: string;
  source: string;
  notes: string | null;
  createdAt: string;
};

type MembershipRow = {
  id: string;
  memberNo: string;
  studentId: string;
  studentNo: string;
  studentName: string;
  studentEmail: string | null;
  studentPhone: string | null;
  tier: string;
  points: number;
  joinedAt: string | null;
  expiresAt: string | null;
  notes: string | null;
};

const BOOKING_STATUS_LABEL: Record<string, string> = {
  PENDING: "🟡 待確認",
  CONFIRMED: "✅ 已確認",
  CANCELLED: "🚫 已取消",
  COMPLETED: "🏁 已完成",
};

const BOOKING_STATUS_CLASS: Record<string, string> = {
  PENDING: "border-amber-200 bg-amber-50 text-amber-700",
  CONFIRMED: "border-green-200 bg-green-50 text-green-700",
  CANCELLED: "border-slate-200 bg-slate-100 text-slate-500",
  COMPLETED: "border-indigo-200 bg-indigo-50 text-indigo-700",
};

const SOURCE_LABEL: Record<string, string> = {
  STAFF: "🏢 職員",
  WEB: "🌐 網上",
};

const TIER_LABEL: Record<string, string> = {
  BASIC: "🥉 基本",
  SILVER: "🥈 銀卡",
  GOLD: "🥇 金卡",
};

const TIER_CLASS: Record<string, string> = {
  BASIC: "border-slate-200 bg-slate-100 text-slate-600",
  SILVER: "border-slate-300 bg-slate-50 text-slate-700",
  GOLD: "border-amber-200 bg-amber-50 text-amber-700",
};

function MembershipEditRow({
  row,
  onChanged,
  onClose,
}: {
  row: MembershipRow;
  onChanged: () => Promise<void>;
  onClose: () => void;
}) {
  const updateM = trpc.education.membership.update.useMutation();
  const [tier, setTier] = useState(row.tier);
  const [points, setPoints] = useState(String(row.points));
  const [expiresAt, setExpiresAt] = useState(row.expiresAt ?? "");
  const [notes, setNotes] = useState(row.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const pointsNum = Number(points);
    if (!Number.isInteger(pointsNum) || pointsNum < 0) {
      setError("積分必須為 0 或以上嘅整數");
      return;
    }
    setBusy(true);
    try {
      await updateM.mutateAsync({
        id: row.id,
        tier: tier as "BASIC" | "SILVER" | "GOLD",
        points: pointsNum,
        expiresAt: toNullable(expiresAt),
        notes: toNullable(notes),
      });
      await onChanged();
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSave} className="space-y-3 rounded-lg border border-blue-200 bg-blue-50/50 p-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="🏅 等級">
          <select
            className={inputClass}
            value={tier}
            onChange={(e) => setTier(e.target.value)}
            data-testid="membership-edit-tier"
          >
            <option value="BASIC">🥉 基本（BASIC）</option>
            <option value="SILVER">🥈 銀卡（SILVER）</option>
            <option value="GOLD">🥇 金卡（GOLD）</option>
          </select>
        </Field>
        <Field label="⭐ 積分">
          <input
            className={inputClass}
            type="number"
            min={0}
            value={points}
            onChange={(e) => setPoints(e.target.value)}
            data-testid="membership-edit-points"
          />
        </Field>
        <Field label="📅 到期日（留空＝永久）">
          <input
            className={inputClass}
            type="date"
            value={expiresAt}
            onChange={(e) => setExpiresAt(e.target.value)}
            data-testid="membership-edit-expires"
          />
        </Field>
        <Field label="📝 備註">
          <input
            className={inputClass}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            data-testid="membership-edit-notes"
          />
        </Field>
      </div>
      <ErrorNote message={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" size="sm" loading={busy} icon={<Icon name="save" size={14} />}>
          💾 儲存會員
        </Button>
        <Button variant="ghost" size="sm" onClick={onClose} icon={<Icon name="x" size={14} />}>
          ✖️ 取消
        </Button>
      </div>
    </form>
  );
}

export function BookingsMembersManager() {
  const utils = trpc.useUtils();
  const [statusFilter, setStatusFilter] = useState("");
  const bookingsQ = trpc.education.booking.list.useQuery({
    status: statusFilter || undefined,
  });
  const membershipsQ = trpc.education.membership.list.useQuery({});
  const coursesQ = trpc.education.course.list.useQuery();
  const studentsQ = trpc.education.student.list.useQuery({});

  const createBookingM = trpc.education.booking.create.useMutation();
  const statusM = trpc.education.booking.updateStatus.useMutation();
  const deleteBookingM = trpc.education.booking.delete.useMutation();
  const createMembershipM = trpc.education.membership.create.useMutation();
  const deleteMembershipM = trpc.education.membership.delete.useMutation();

  // ---- booking create form ----
  const [bName, setBName] = useState("");
  const [bPhone, setBPhone] = useState("");
  const [bEmail, setBEmail] = useState("");
  const [bCourseId, setBCourseId] = useState("");
  const [bDate, setBDate] = useState("");
  const [bTime, setBTime] = useState("");
  const [bNotes, setBNotes] = useState("");
  const [bookingError, setBookingError] = useState<string | null>(null);
  const [bookingSuccess, setBookingSuccess] = useState<string | null>(null);
  const [bookingBusy, setBookingBusy] = useState<string | null>(null);

  // ---- membership create form ----
  const [mStudentId, setMStudentId] = useState("");
  const [mTier, setMTier] = useState("BASIC");
  const [mPoints, setMPoints] = useState("0");
  const [mJoinedAt, setMJoinedAt] = useState(() => todayString());
  const [mExpiresAt, setMExpiresAt] = useState("");
  const [mNotes, setMNotes] = useState("");
  const [memberError, setMemberError] = useState<string | null>(null);
  const [memberSuccess, setMemberSuccess] = useState<string | null>(null);
  const [memberBusy, setMemberBusy] = useState(false);
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);

  const bookings = (bookingsQ.data?.bookings ?? []) as BookingRow[];
  const memberships = (membershipsQ.data?.memberships ?? []) as MembershipRow[];
  const courses = (coursesQ.data?.courses ?? []) as Array<{ id: string; code: string; name: string; status?: string }>;
  const students = (studentsQ.data?.students ?? []) as Array<{ id: string; studentNo: string; name: string }>;
  const memberStudentIds = new Set(memberships.map((m) => m.studentId));
  const availableStudents = students.filter((s) => !memberStudentIds.has(s.id));

  async function refreshBookings() {
    await utils.education.booking.invalidate();
    await bookingsQ.refetch();
  }

  async function refreshMemberships() {
    await utils.education.membership.invalidate();
    await membershipsQ.refetch();
  }

  async function onCreateBooking(e: FormEvent) {
    e.preventDefault();
    setBookingError(null);
    setBookingSuccess(null);
    if (!bName.trim() || !bPhone.trim()) {
      setBookingError("請填學生姓名同聯絡電話");
      return;
    }
    setBookingBusy("create");
    try {
      const res = await createBookingM.mutateAsync({
        studentName: bName.trim(),
        phone: bPhone.trim(),
        email: toNullable(bEmail),
        courseId: toNullable(bCourseId),
        preferredDate: toNullable(bDate),
        preferredTime: toNullable(bTime),
        notes: toNullable(bNotes),
      });
      setBookingSuccess(`✅ 已新增預約 ${res.booking.bookingNo}（${res.booking.studentName}）`);
      setBName("");
      setBPhone("");
      setBEmail("");
      setBCourseId("");
      setBDate("");
      setBTime("");
      setBNotes("");
      await refreshBookings();
    } catch (err) {
      setBookingError(friendlyError(err));
    } finally {
      setBookingBusy(null);
    }
  }

  async function onBookingStatus(row: BookingRow, status: "CONFIRMED" | "CANCELLED" | "COMPLETED") {
    setBookingError(null);
    setBookingSuccess(null);
    setBookingBusy(`${row.id}:${status}`);
    try {
      const res = await statusM.mutateAsync({ id: row.id, status });
      setBookingSuccess(
        `✅ 預約 ${res.booking.bookingNo} 已更新為「${BOOKING_STATUS_LABEL[status] ?? status}」`,
      );
      await refreshBookings();
    } catch (err) {
      setBookingError(friendlyError(err));
    } finally {
      setBookingBusy(null);
    }
  }

  async function onDeleteBooking(row: BookingRow) {
    if (!window.confirm(`🗑️ 確定刪除預約 ${row.bookingNo}（${row.studentName}）？`)) return;
    setBookingError(null);
    setBookingSuccess(null);
    setBookingBusy(`${row.id}:delete`);
    try {
      await deleteBookingM.mutateAsync({ id: row.id });
      setBookingSuccess(`🗑️ 已刪除預約 ${row.bookingNo}`);
      await refreshBookings();
    } catch (err) {
      setBookingError(friendlyError(err));
    } finally {
      setBookingBusy(null);
    }
  }

  async function onCreateMembership(e: FormEvent) {
    e.preventDefault();
    setMemberError(null);
    setMemberSuccess(null);
    if (!mStudentId) {
      setMemberError("請揀選學生");
      return;
    }
    const pointsNum = Number(mPoints || "0");
    if (!Number.isInteger(pointsNum) || pointsNum < 0) {
      setMemberError("積分必須為 0 或以上嘅整數");
      return;
    }
    setMemberBusy(true);
    try {
      const res = await createMembershipM.mutateAsync({
        studentId: mStudentId,
        tier: mTier as "BASIC" | "SILVER" | "GOLD",
        points: pointsNum,
        joinedAt: toNullable(mJoinedAt),
        expiresAt: toNullable(mExpiresAt),
        notes: toNullable(mNotes),
      });
      setMemberSuccess(
        `✅ 已新增會員 ${res.membership.memberNo}（${res.membership.studentName}）`,
      );
      setMStudentId("");
      setMTier("BASIC");
      setMPoints("0");
      setMJoinedAt(todayString());
      setMExpiresAt("");
      setMNotes("");
      await refreshMemberships();
    } catch (err) {
      setMemberError(friendlyError(err));
    } finally {
      setMemberBusy(false);
    }
  }

  async function onDeleteMembership(row: MembershipRow) {
    if (!window.confirm(`🗑️ 確定刪除會員 ${row.memberNo}（${row.studentName}）？`)) return;
    setMemberError(null);
    setMemberSuccess(null);
    setMemberBusy(true);
    try {
      await deleteMembershipM.mutateAsync({ id: row.id });
      setMemberSuccess(`🗑️ 已刪除會員 ${row.memberNo}`);
      await refreshMemberships();
    } catch (err) {
      setMemberError(friendlyError(err));
    } finally {
      setMemberBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* ---------- 課程預約 ---------- */}
      <form onSubmit={onCreateBooking} className={cardClass} data-testid="booking-create-form">
        <h2 className="font-semibold text-slate-900">➕ 新增課程預約</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="🎓 學生姓名 *">
            <input
              className={inputClass}
              value={bName}
              onChange={(e) => setBName(e.target.value)}
              placeholder="例如：陳小明"
              required
              data-testid="booking-create-name"
            />
          </Field>
          <Field label="📞 聯絡電話 *">
            <input
              className={inputClass}
              value={bPhone}
              onChange={(e) => setBPhone(e.target.value)}
              placeholder="例如：98765432"
              required
              data-testid="booking-create-phone"
            />
          </Field>
          <Field label="📧 電郵">
            <input
              className={inputClass}
              type="email"
              value={bEmail}
              onChange={(e) => setBEmail(e.target.value)}
              placeholder="例如：parent@example.com"
              data-testid="booking-create-email"
            />
          </Field>
          <Field label="📚 課程">
            <select
              className={inputClass}
              value={bCourseId}
              onChange={(e) => setBCourseId(e.target.value)}
              data-testid="booking-create-course"
            >
              <option value="">— 未指定 —</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} · {c.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="📅 期望日期">
            <input
              className={inputClass}
              type="date"
              value={bDate}
              onChange={(e) => setBDate(e.target.value)}
              data-testid="booking-create-date"
            />
          </Field>
          <Field label="⏰ 期望時間">
            <input
              className={inputClass}
              type="time"
              value={bTime}
              onChange={(e) => setBTime(e.target.value)}
              data-testid="booking-create-time"
            />
          </Field>
          <Field label="📝 備註" className="lg:col-span-2">
            <input
              className={inputClass}
              value={bNotes}
              onChange={(e) => setBNotes(e.target.value)}
              placeholder="例如：想試堂／指定導師"
              data-testid="booking-create-notes"
            />
          </Field>
        </div>
        <ErrorNote message={bookingError} />
        <SuccessNote message={bookingSuccess} />
        <Button
          type="submit"
          variant="primary"
          loading={bookingBusy === "create"}
          icon={<Icon name="plus" size={16} />}
          data-testid="booking-create-submit"
        >
          ➕ 新增預約
        </Button>
      </form>

      <div className={`${cardClass} overflow-hidden p-0`}>
        <div className="flex flex-wrap items-end justify-between gap-3 px-4 pt-4">
          <h2 className="font-semibold text-slate-900">📅 課程預約（{bookings.length}）</h2>
          <Field label="🔎 按狀態篩選" className="w-44">
            <select
              className={inputClass}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              data-testid="booking-status-filter"
            >
              <option value="">全部狀態</option>
              <option value="PENDING">🟡 待確認</option>
              <option value="CONFIRMED">✅ 已確認</option>
              <option value="CANCELLED">🚫 已取消</option>
              <option value="COMPLETED">🏁 已完成</option>
            </select>
          </Field>
        </div>
        {bookingsQ.isLoading ? (
          <p className="px-4 py-6 text-sm text-slate-500">載入中…</p>
        ) : bookingsQ.error ? (
          <p className="px-4 py-6 text-sm text-red-600">{friendlyError(bookingsQ.error)}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50">
                  <th className={thClass}>編號</th>
                  <th className={thClass}>學生</th>
                  <th className={thClass}>電話／電郵</th>
                  <th className={thClass}>課程</th>
                  <th className={thClass}>期望日期／時間</th>
                  <th className={thClass}>來源</th>
                  <th className={thClass}>狀態</th>
                  <th className={thClass}>備註</th>
                  <th className={thClass}>操作</th>
                </tr>
              </thead>
              <tbody>
                {bookings.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center text-slate-400">
                      未有課程預約。
                    </td>
                  </tr>
                ) : (
                  bookings.map((b) => (
                    <tr key={b.id} className="border-b border-slate-100" data-testid={`booking-row-${b.bookingNo}`}>
                      <td className="whitespace-nowrap px-4 py-2 font-mono text-xs">
                        <div>{b.bookingNo}</div>
                        <div className="text-[10px] text-slate-400">{formatDateTime(b.createdAt)}</div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-2 font-medium text-slate-900">{b.studentName}</td>
                      <td className="px-4 py-2 text-xs text-slate-600">
                        <div>{b.phone}</div>
                        {b.email && <div className="text-slate-400">{b.email}</div>}
                      </td>
                      <td className="px-4 py-2 text-xs text-slate-600">
                        {b.courseName ? `${b.courseCode ? `${b.courseCode} · ` : ""}${b.courseName}` : "—"}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2 text-xs text-slate-600">
                        <div>{b.preferredDate ? formatDate(b.preferredDate) : "—"}</div>
                        {b.preferredTime && <div className="text-slate-400">⏰ {b.preferredTime}</div>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2 text-xs">
                        {SOURCE_LABEL[b.source] ?? b.source}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2" data-testid="booking-status">
                        <StatusBadge
                          label={BOOKING_STATUS_LABEL[b.status] ?? b.status}
                          className={BOOKING_STATUS_CLASS[b.status] ?? BOOKING_STATUS_CLASS.PENDING}
                        />
                      </td>
                      <td className="max-w-[180px] px-4 py-2 text-xs text-slate-500">
                        <span className="line-clamp-2">{b.notes ?? "—"}</span>
                      </td>
                      <td className="px-4 py-2">
                        <div className="flex flex-wrap gap-1.5">
                          {b.status !== "CONFIRMED" && b.status !== "COMPLETED" && (
                            <Button
                              variant="primary"
                              size="sm"
                              loading={bookingBusy === `${b.id}:CONFIRMED`}
                              disabled={bookingBusy !== null}
                              onClick={() => onBookingStatus(b, "CONFIRMED")}
                              icon={<Icon name="check" size={14} />}
                              data-testid={`booking-confirm-${b.bookingNo}`}
                            >
                              ✅ 確認
                            </Button>
                          )}
                          {b.status !== "CANCELLED" && b.status !== "COMPLETED" && (
                            <Button
                              variant="secondary"
                              size="sm"
                              loading={bookingBusy === `${b.id}:CANCELLED`}
                              disabled={bookingBusy !== null}
                              onClick={() => onBookingStatus(b, "CANCELLED")}
                              icon={<Icon name="x" size={14} />}
                              data-testid={`booking-cancel-${b.bookingNo}`}
                            >
                              🚫 取消
                            </Button>
                          )}
                          {b.status !== "COMPLETED" && b.status !== "CANCELLED" && (
                            <Button
                              variant="secondary"
                              size="sm"
                              loading={bookingBusy === `${b.id}:COMPLETED`}
                              disabled={bookingBusy !== null}
                              onClick={() => onBookingStatus(b, "COMPLETED")}
                              icon={<Icon name="check" size={14} />}
                              data-testid={`booking-complete-${b.bookingNo}`}
                            >
                              🏁 完成
                            </Button>
                          )}
                          <Button
                            variant="danger"
                            size="sm"
                            loading={bookingBusy === `${b.id}:delete`}
                            disabled={bookingBusy !== null}
                            onClick={() => onDeleteBooking(b)}
                            icon={<Icon name="trash" size={14} />}
                            data-testid={`booking-delete-${b.bookingNo}`}
                          >
                            🗑️ 刪除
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

      {/* ---------- 會員 ---------- */}
      <form onSubmit={onCreateMembership} className={cardClass} data-testid="membership-create-form">
        <h2 className="font-semibold text-slate-900">➕ 新增會員會籍</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="🎓 學生 *" className="lg:col-span-2">
            <select
              className={inputClass}
              value={mStudentId}
              onChange={(e) => setMStudentId(e.target.value)}
              required
              data-testid="membership-create-student"
            >
              <option value="">— 請揀學生 —</option>
              {availableStudents.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.studentNo} · {s.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="🏅 會員等級">
            <select
              className={inputClass}
              value={mTier}
              onChange={(e) => setMTier(e.target.value)}
              data-testid="membership-create-tier"
            >
              <option value="BASIC">🥉 基本（BASIC）</option>
              <option value="SILVER">🥈 銀卡（SILVER）</option>
              <option value="GOLD">🥇 金卡（GOLD）</option>
            </select>
          </Field>
          <Field label="⭐ 積分">
            <input
              className={inputClass}
              type="number"
              min={0}
              value={mPoints}
              onChange={(e) => setMPoints(e.target.value)}
              data-testid="membership-create-points"
            />
          </Field>
          <Field label="📅 入會日期">
            <input
              className={inputClass}
              type="date"
              value={mJoinedAt}
              onChange={(e) => setMJoinedAt(e.target.value)}
              data-testid="membership-create-joined"
            />
          </Field>
          <Field label="📅 到期日（留空＝永久）">
            <input
              className={inputClass}
              type="date"
              value={mExpiresAt}
              onChange={(e) => setMExpiresAt(e.target.value)}
              data-testid="membership-create-expires"
            />
          </Field>
          <Field label="📝 備註" className="lg:col-span-2">
            <input
              className={inputClass}
              value={mNotes}
              onChange={(e) => setMNotes(e.target.value)}
              placeholder="例如：舊生優惠"
              data-testid="membership-create-notes"
            />
          </Field>
        </div>
        <ErrorNote message={memberError} />
        <SuccessNote message={memberSuccess} />
        <Button
          type="submit"
          variant="primary"
          loading={memberBusy}
          icon={<Icon name="plus" size={16} />}
          data-testid="membership-create-submit"
        >
          ➕ 新增會員
        </Button>
        {students.length > 0 && availableStudents.length === 0 && (
          <p className="text-xs text-slate-400">所有學生已經有會員會籍。</p>
        )}
      </form>

      <div className={`${cardClass} overflow-hidden p-0`}>
        <div className="flex items-center justify-between gap-2 px-4 pt-4">
          <h2 className="font-semibold text-slate-900">🎫 會員一覽（{memberships.length}）</h2>
        </div>
        {membershipsQ.isLoading ? (
          <p className="px-4 py-6 text-sm text-slate-500">載入中…</p>
        ) : membershipsQ.error ? (
          <p className="px-4 py-6 text-sm text-red-600">{friendlyError(membershipsQ.error)}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50">
                  <th className={thClass}>會員編號</th>
                  <th className={thClass}>學生</th>
                  <th className={thClass}>等級</th>
                  <th className={thClass}>積分</th>
                  <th className={thClass}>入會日期</th>
                  <th className={thClass}>到期日</th>
                  <th className={thClass}>備註</th>
                  <th className={thClass}>操作</th>
                </tr>
              </thead>
              <tbody>
                {memberships.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                      未有會員會籍。
                    </td>
                  </tr>
                ) : (
                  memberships.map((m) => (
                    <Fragment key={m.id}>
                      <tr className="border-b border-slate-100" data-testid={`membership-row-${m.memberNo}`}>
                        <td className="whitespace-nowrap px-4 py-2 font-mono text-xs">{m.memberNo}</td>
                        <td className="px-4 py-2">
                          <div className="whitespace-nowrap font-medium text-slate-900">{m.studentName}</div>
                          <div className="font-mono text-[11px] text-slate-500">{m.studentNo}</div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-2" data-testid="membership-tier">
                          <StatusBadge
                            label={TIER_LABEL[m.tier] ?? m.tier}
                            className={TIER_CLASS[m.tier] ?? TIER_CLASS.BASIC}
                          />
                        </td>
                        <td className="whitespace-nowrap px-4 py-2 font-mono text-xs" data-testid="membership-points">
                          ⭐ {m.points}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2 text-xs text-slate-600">
                          {m.joinedAt ? formatDate(m.joinedAt) : "—"}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2 text-xs text-slate-600">
                          {m.expiresAt ? formatDate(m.expiresAt) : "永久"}
                        </td>
                        <td className="max-w-[200px] px-4 py-2 text-xs text-slate-500">{m.notes ?? "—"}</td>
                        <td className="px-4 py-2">
                          <div className="flex flex-wrap gap-1.5">
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => setEditingMemberId(editingMemberId === m.id ? null : m.id)}
                              icon={<Icon name="pen" size={14} />}
                              data-testid={`membership-edit-${m.memberNo}`}
                            >
                              ✏️ 編輯
                            </Button>
                            <Button
                              variant="danger"
                              size="sm"
                              loading={memberBusy}
                              disabled={memberBusy}
                              onClick={() => onDeleteMembership(m)}
                              icon={<Icon name="trash" size={14} />}
                              data-testid={`membership-delete-${m.memberNo}`}
                            >
                              🗑️ 刪除
                            </Button>
                          </div>
                        </td>
                      </tr>
                      {editingMemberId === m.id && (
                        <tr className="border-b border-slate-100">
                          <td colSpan={8} className="px-4 py-3">
                            <MembershipEditRow
                              row={m}
                              onChanged={async () => {
                                setMemberSuccess(`✅ 已更新會員 ${m.memberNo}`);
                                await refreshMemberships();
                              }}
                              onClose={() => setEditingMemberId(null)}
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
