"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { ErrorNote, Field, SuccessNote, inputClass } from "@/components/education/shared";

export function PublicBookingForm({
  companyCode,
  companyName,
  courses,
}: {
  companyCode: string;
  companyName: string;
  courses: Array<{ id: string; code: string; name: string }>;
}) {
  const [studentName, setStudentName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [courseId, setCourseId] = useState("");
  const [preferredDate, setPreferredDate] = useState("");
  const [preferredTime, setPreferredTime] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (!studentName.trim() || !phone.trim()) {
      setError("請填學生姓名同聯絡電話");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/book/${encodeURIComponent(companyCode)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          studentName: studentName.trim(),
          phone: phone.trim(),
          email: email.trim() || null,
          courseId: courseId || null,
          preferredDate: preferredDate || null,
          preferredTime: preferredTime || null,
          notes: notes.trim() || null,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        booking?: { bookingNo?: string };
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.message ?? "預約失敗，請稍後再試");
      }
      setSuccess(
        `✅ 預約已遞交！預約編號：${data.booking?.bookingNo ?? ""}。${companyName} 職員會盡快致電／電郵聯絡你確認。`,
      );
      setStudentName("");
      setPhone("");
      setEmail("");
      setCourseId("");
      setPreferredDate("");
      setPreferredTime("");
      setNotes("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "預約失敗，請稍後再試");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-3" data-testid="public-booking-form">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="🎓 學生姓名 *">
          <input
            className={inputClass}
            value={studentName}
            onChange={(e) => setStudentName(e.target.value)}
            placeholder="例如：陳小明"
            required
            data-testid="public-booking-name"
          />
        </Field>
        <Field label="📞 聯絡電話 *">
          <input
            className={inputClass}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="例如：98765432"
            required
            data-testid="public-booking-phone"
          />
        </Field>
        <Field label="📧 電郵">
          <input
            className={inputClass}
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="例如：parent@example.com"
            data-testid="public-booking-email"
          />
        </Field>
        <Field label="📚 想報讀課程">
          <select
            className={inputClass}
            value={courseId}
            onChange={(e) => setCourseId(e.target.value)}
            data-testid="public-booking-course"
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
            value={preferredDate}
            onChange={(e) => setPreferredDate(e.target.value)}
            data-testid="public-booking-date"
          />
        </Field>
        <Field label="⏰ 期望時間">
          <input
            className={inputClass}
            type="time"
            value={preferredTime}
            onChange={(e) => setPreferredTime(e.target.value)}
            data-testid="public-booking-time"
          />
        </Field>
      </div>
      <Field label="📝 備註">
        <textarea
          className={`${inputClass} min-h-20`}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="例如：想試堂／小朋友年級"
          data-testid="public-booking-notes"
        />
      </Field>
      <ErrorNote message={error} />
      <SuccessNote message={success} />
      <Button
        type="submit"
        variant="primary"
        loading={busy}
        className="w-full"
        data-testid="public-booking-submit"
      >
        📨 遞交預約
      </Button>
    </form>
  );
}
