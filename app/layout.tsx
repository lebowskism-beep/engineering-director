import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  icons: { icon: "/apprentice-mark.svg" },
  title: "Apprentice | Your AI workspace",
  description: "A calm, capable AI workspace for thinking, building, and getting real work done.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
