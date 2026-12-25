import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  icons: { icon: "/autodev-mark.svg" },
  title: "AutoDev",
  description: "AutoDev is an autonomous software engineering agent that plans, builds, tests, and explains its work.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
