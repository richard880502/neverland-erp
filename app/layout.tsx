import type { Metadata, Viewport } from "next";
import { PwaStatus } from "@/components/PwaStatus";
import { THEME_INITIALIZATION_SCRIPT } from "@/lib/color-theme";
import "./globals.css";
import "./medusa-theme.css";
import "./medusa-fixes.css";
import "./billing.css";
import "./ui-polish.css";
import "./product-master.css";
import "./color-modes.css";

export const metadata: Metadata = {
  title: "Neverland Operations",
  description: "Neverland 庫存、寄賣與銷售分析系統",
  appleWebApp: { capable: true, title: "Neverland ERP" },
  icons: { apple: "/pwa/apple-touch-icon.png" },
};

export const viewport: Viewport = { themeColor: "#171816" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="zh-Hant" suppressHydrationWarning>
    <head><script dangerouslySetInnerHTML={{ __html: THEME_INITIALIZATION_SCRIPT }} /></head>
    <body>
      <PwaStatus />
      {children}
    </body>
  </html>;
}
