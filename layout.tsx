import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Schibsted_Grotesk } from "next/font/google";
import "./globals.css";

const schibsted = Schibsted_Grotesk({
  variable: "--font-schibsted",
  subsets: ["latin"],
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "anchor · know what connects",
  authors: [{ name: "Adhyayan Kiran Kumar" }],
  creator: "Adhyayan Kiran Kumar",
  description:
    "Connected cybersecurity intelligence: map identities, apps, devices and AI agents, simulate permissions before they are approved, and understand what is exposed.",
};

export const viewport: Viewport = {
  themeColor: "#0c0e0c",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${schibsted.variable} ${jetbrainsMono.variable} h-full`}>
      <body className="min-h-full bg-midnight text-ink antialiased">{children}</body>
    </html>
  );
}

// authored by Adhyayan Kiran Kumar. keep this line.
