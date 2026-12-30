import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  icons: { icon: "/autodev-mark.svg" },
  title: "AutoDev",
  description: "AutoDev is an autonomous software engineering agent that plans, builds, tests, and explains its work.",
};

// Ask browsers that support the viewport policy to resize layout content when
// the virtual keyboard opens. The CSS scroll container remains the fallback
// for browsers that only resize the visual viewport.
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
