import type { Metadata, Viewport } from "next"
import { cookies } from "next/headers"

import { HistoryListener } from "@/components/history-listener"
import { ThemedToaster } from "@/components/themed-toaster"
import {
  parseThemePreference,
  THEME_COOKIE,
  THEME_INIT_SCRIPT,
} from "@/lib/theme"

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

// Next sends error and notFound() pages as an empty document that stays blank
// until scripts run. This tag is included, so the blank page has the right tone.
export async function generateViewport(): Promise<Viewport> {
  const theme = parseThemePreference((await cookies()).get(THEME_COOKIE)?.value)
  return { colorScheme: theme === "system" ? "light dark" : theme }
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
        <HistoryListener />
        <ThemedToaster />
      </body>
    </html>
  )
}
