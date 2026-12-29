import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "🎓 教育中心會計系統",
  description: "教育中心／補習社專用記帳系統：收支紀錄、財務報表、防篡改檢查",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="zh-Hant-HK"
      // 瀏覽器 extension 可能喺 hydrate 前改 <html> 的 class/attribute（例如密碼管理器）；
      // suppressHydrationWarning 只會略過此元素屬性差異，唔影響 app 邏輯
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
