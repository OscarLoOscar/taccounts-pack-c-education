import { BookingsMembersManager } from "@/components/education/bookings-members-manager";

export const metadata = { title: "📅 課程預約／會員 — 教育中心會計系統" };

export default function Page() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">📅 課程預約／會員</h1>
      <BookingsMembersManager />
    </div>
  );
}
