import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  icons: { icon: "/apprentice-mark.svg" },
  title: "Apprentice | Your AI workspace",
  description: "A calm, capable AI workspace for thinking, building, and getting real work done.",
};

// Keep the layout viewport synchronized with the visual viewport when mobile keyboards open.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  interactiveWidget: "resizes-content",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
