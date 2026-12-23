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
  title: "Valkyrie",
  description: "Build audited, production-ready applications from a prompt or architecture spec.",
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
