import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AdminGate } from "@/components/AdminGate";
import "./globals.css";

export const metadata: Metadata = {
  title: "Sojona Admin",
  description: "Verification review and platform administration for Sojona.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
      </head>
      <body>
        <AdminGate>{children}</AdminGate>
      </body>
    </html>
  );
}
