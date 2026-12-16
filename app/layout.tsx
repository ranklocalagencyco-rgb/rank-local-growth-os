import type { Metadata } from "next";

import "./globals.css";
import { readOwnerAccess } from "@/auth/session";
import { Navigation } from "@/ui/navigation";
import { SessionHistory } from "@/ui/session-history";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Rank Local Growth OS",
  description: "Evidence-backed local growth operations.",
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const access = await readOwnerAccess();
  return (
    <html lang="en">
      <body>
        <SessionHistory stamp={access.status === "owner" ? access.stamp : null}>
          {access.status === "owner" ? <Navigation /> : null}
        </SessionHistory>
        {children}
      </body>
    </html>
  );
}
