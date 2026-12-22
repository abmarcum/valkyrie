import type { Metadata } from "next";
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
  title: "Valkyrie — Enterprise Application Synthesis",
  description:
    "Autonomous multi-agent platform generating security-audited, production-ready enterprise applications from one-shot prompts or Enterprise Architecture specifications — running 100% natively on Vercel.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased bg-[#F5F5F7] text-[#1D1D1F]`}
    >
      <body className="min-h-full flex flex-col bg-[#F5F5F7] text-[#1D1D1F]">{children}</body>
    </html>
  );
}
