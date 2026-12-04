import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AdminGate } from "@/components/AdminGate";
import "./globals.css";

export const metadata: Metadata = {
  title: "TransitX Admin",
  description: "Verification review and platform administration for TransitX.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <AdminGate>{children}</AdminGate>
      </body>
    </html>
  );
}
