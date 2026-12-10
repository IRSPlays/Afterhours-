import type { Metadata, Viewport } from "next";
import { Bebas_Neue, Creepster, Permanent_Marker, Special_Elite, VT323 } from "next/font/google";
import "./globals.css";

const display = Bebas_Neue({ variable: "--font-display", weight: "400", subsets: ["latin"] });
const hud = VT323({ variable: "--font-hud", weight: "400", subsets: ["latin"] });
const type = Special_Elite({ variable: "--font-type", weight: "400", subsets: ["latin"] });
const party = Creepster({ variable: "--font-party", weight: "400", subsets: ["latin"] });
const marker = Permanent_Marker({ variable: "--font-marker", weight: "400", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "AFTERHOURS — Level Fun",
  description: "A walk-around survival game for two phones. Collect coins, find the golden tickets, and don't let the guests catch you when the lights go out.",
  appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "AFTERHOURS" },
  icons: { icon: "/icon-192.png", apple: "/apple-icon.png" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#0a0907",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${display.variable} ${hud.variable} ${type.variable} ${party.variable} ${marker.variable}`}>
      <body>{children}</body>
    </html>
  );
}
