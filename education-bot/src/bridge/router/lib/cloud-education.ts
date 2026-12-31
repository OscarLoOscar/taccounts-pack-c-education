import { createHmac, createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

export function cloudEducationConfigured(): boolean {
  return Boolean(
    process.env.EDUCATION_CLOUD_URL &&
      process.env.EDUCATION_CLOUD_KEY_ID &&
      process.env.EDUCATION_CLOUD_SECRET,
  );
}

export async function cloudEducationRequest(
  method: string,
  apiPath: string,
  json?: unknown,
): Promise<Record<string, any>> {
  const base = process.env.EDUCATION_CLOUD_URL!.replace(/\/+$/, '');
  const pathname = `/api/integration/v1${apiPath}`;
  const rawBody = json === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(json), 'utf8');
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', process.env.EDUCATION_CLOUD_SECRET!)
    .update(`${timestamp}\n${method}\n${pathname}\n${sha256Hex(rawBody)}`)
    .digest('hex');
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.EDUCATION_CLOUD_KEY_ID}.${process.env.EDUCATION_CLOUD_SECRET}`,
      'x-timestamp': timestamp,
      'x-signature': signature,
      ...(json === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: method === 'GET' ? undefined : rawBody,
  });
  const body = (await response.json().catch(() => ({}))) as {
    error?: { message?: string };
    message?: string;
  } & Record<string, unknown>;
  if (!response.ok) {
    throw new Error(body.error?.message || body.message || `cloud ${response.status}`);
  }
  return body;
}

export async function cloudSubmitReceipt(input: {
  imagePath: string;
  extraction: {
    amount_cents?: number;
    payment_date?: string | null;
    payer?: string | null;
    student_name?: string | null;
    bank_reference?: string | null;
    invoice_number?: string | null;
    raw_text?: string | null;
  };
  visionText?: string | null;
}) {
  const bytes = fs.readFileSync(input.imagePath);
  const amount = ((input.extraction.amount_cents ?? 0) / 100).toFixed(2);
  return cloudEducationRequest('POST', '/education/receipts', {
    amount,
    paymentDate: input.extraction.payment_date || null,
    payerName: input.extraction.payer || null,
    studentName: input.extraction.student_name || null,
    bankRef: input.extraction.bank_reference || null,
    invoiceDocNo: input.extraction.invoice_number || null,
    rawText: input.extraction.raw_text || input.visionText || null,
    sourceFilename: path.basename(input.imagePath),
    sourceSha256: sha256Hex(bytes),
    sourceMimeType: input.imagePath.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg',
    sourceContentBase64: bytes.toString('base64'),
    extractedJson: { extraction: input.extraction, visionText: input.visionText ?? null },
    autoConfirm: true,
  });
}

export async function cloudParentLeave(input: {
  phone?: string | null;
  sessionDate: string;
  enrollmentNo?: string | null;
  remark?: string | null;
}) {
  return cloudEducationRequest('POST', '/education/leave', {
    phone: input.phone || null,
    sessionDate: input.sessionDate,
    enrollmentNo: input.enrollmentNo || null,
    remark: input.remark || null,
  });
}

export async function cloudScheduleMakeup(input: {
  enrollmentNo: string;
  originalDate: string;
  makeupDate: string;
  remark?: string | null;
}) {
  return cloudEducationRequest('POST', '/education/makeups', {
    enrollmentNo: input.enrollmentNo,
    originalDate: input.originalDate,
    makeupDate: input.makeupDate,
    remark: input.remark || null,
  });
}

export async function cloudListCourses() {
  return cloudEducationRequest('GET', '/education/courses');
}

export async function cloudCreateCourse(input: { name: string; fee: string }) {
  return cloudEducationRequest('POST', '/education/courses', {
    name: input.name,
    fee: input.fee,
    planType: 'MONTHLY',
  });
}

export async function cloudListClasses() {
  return cloudEducationRequest('GET', '/education/classes');
}

export async function cloudCreateClass(input: {
  courseCode: string;
  name: string;
  room: string;
}) {
  return cloudEducationRequest('POST', '/education/classes', input);
}

export async function cloudListAttendance() {
  return cloudEducationRequest('GET', '/education/attendance');
}

export async function cloudAttendanceSummary(student?: string) {
  const q = student ? `?student=${encodeURIComponent(student)}` : '';
  return cloudEducationRequest('GET', `/education/attendance/summary${q}`);
}

export async function cloudRollAttendance(input: {
  classRef: string;
  sessionDate: string;
  entries: Array<{ studentRef: string; status: string }>;
}) {
  return cloudEducationRequest('POST', '/education/attendance', input);
}

export async function cloudListReceipts(status?: string) {
  const q = status ? `?status=${encodeURIComponent(status)}` : '';
  return cloudEducationRequest('GET', `/education/receipts${q}`);
}

export async function cloudConfirmReceipt(receiptId: string) {
  return cloudEducationRequest('POST', `/education/receipts/${receiptId}/confirm`, {});
}

export async function cloudAttachReceipt(receiptId: string, invoiceDocNo: string) {
  return cloudEducationRequest('POST', `/education/receipts/${receiptId}/attach`, { invoiceDocNo });
}

export async function cloudRejectReceipt(receiptId: string) {
  return cloudEducationRequest('POST', `/education/receipts/${receiptId}/reject`, {});
}

export async function cloudListTuition(period?: string) {
  const q = period ? `?period=${encodeURIComponent(period)}` : '';
  return cloudEducationRequest('GET', `/education/tuition-invoices${q}`);
}

export async function cloudGenerateTuition(period: string) {
  return cloudEducationRequest('POST', '/education/tuition-invoices/batch', { period });
}

export async function cloudListStudents() {
  return cloudEducationRequest('GET', '/education/students');
}

export async function cloudCreateStudent(input: {
  name: string;
  guardianName?: string;
  guardianPhone?: string;
}) {
  return cloudEducationRequest('POST', '/education/students', {
    name: input.name,
    guardian: input.guardianName
      ? {
          name: input.guardianName,
          phone: input.guardianPhone || null,
          whatsappPhone: input.guardianPhone || null,
        }
      : null,
  });
}

export async function cloudEnroll(input: {
  studentRef: string;
  courseCode: string;
  classCode?: string;
}) {
  return cloudEducationRequest('POST', '/education/enrollments', {
    studentRef: input.studentRef,
    courseCode: input.courseCode,
    classCode: input.classCode || null,
  });
}

export async function cloudListTutors() {
  return cloudEducationRequest('GET', '/education/tutors');
}

export async function cloudCreateTutor(name: string) {
  return cloudEducationRequest('POST', '/education/tutors', { name });
}

export async function cloudListMakeups() {
  return cloudEducationRequest('GET', '/education/makeups');
}

export async function cloudCompleteMakeup(id: string) {
  return cloudEducationRequest('POST', `/education/makeups/${id}/complete`, {});
}

export async function cloudCancelMakeup(id: string) {
  return cloudEducationRequest('POST', `/education/makeups/${id}/cancel`, {});
}

export async function cloudListNotifications(status?: string) {
  const q = status ? `?status=${encodeURIComponent(status)}` : '';
  return cloudEducationRequest('GET', `/education/notifications${q}`);
}

export async function cloudMarkNotificationSent(id: string) {
  return cloudEducationRequest('POST', `/education/notifications/${id}/sent`, {});
}

export async function cloudClassRemind(classRef: string, sessionDate: string) {
  return cloudEducationRequest('POST', '/education/class-reminders', { classRef, sessionDate });
}

export async function cloudStatementPdf(student: string, period: string) {
  return cloudEducationRequest(
    'GET',
    `/education/statement-pdf?student=${encodeURIComponent(student)}&period=${encodeURIComponent(period)}`,
  );
}

export async function cloudTimetablePdf(classRef?: string) {
  const q = classRef ? `?class=${encodeURIComponent(classRef)}` : '';
  return cloudEducationRequest('GET', `/education/timetable-pdf${q}`);
}

export function writeCloudPdf(filename: string, pdfBase64: string): string {
  const dir = path.join(process.cwd(), 'data', 'cloud-pdf');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, filename.replace(/[\\/]/g, '_'));
  fs.writeFileSync(file, Buffer.from(pdfBase64, 'base64'));
  return file;
}
