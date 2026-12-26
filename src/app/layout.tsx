import type { Metadata } from "next"

import { ThemedToaster } from "@/components/themed-toaster"
import { THEME_INIT_SCRIPT } from "@/lib/theme"

import "./globals.css"

export const metadata: Metadata = {
  title: {
    default: "Drawspace — a little space for big ideas",
    template: "%s · Drawspace",
  },
  description:
    "Your self-hosted home for sketches, diagrams, and shared ideas. Powered by the open-source Excalidraw editor.",
  robots: { index: false, follow: false },
  icons: {
    icon: [
      { url: "/favicon.svg", type: "image/svg+xml" },
      { url: "/favicon.ico", sizes: "any" },
      { url: "/favicon-32.png", type: "image/png", sizes: "32x32" },
      { url: "/favicon-16.png", type: "image/png", sizes: "16x16" },
    ],
    apple: [
      { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
  manifest: "/site.webmanifest",
}

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    // The inline script sets data-theme before React hydrates.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        {children}
        <ThemedToaster />
      </body>
    </html>
  )
}
