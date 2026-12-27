import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import { describe, expect, it } from "vitest"

import {
  parseThemePreference,
  resolveTheme,
  THEME_COLORS,
  THEME_INIT_SCRIPT,
  THEME_STORAGE_KEY,
} from "../../src/lib/theme"

function runInitScript(stored: string | null | Error, systemDark: boolean) {
  const dataset: Record<string, string> = {}
  const metas: Array<{ name?: string; content?: string }> = []
  runInNewContext(THEME_INIT_SCRIPT, {
    localStorage: {
      getItem(key: string) {
        if (stored instanceof Error) throw stored
        return key === THEME_STORAGE_KEY ? stored : null
      },
    },
    matchMedia: () => ({ matches: systemDark }),
    document: {
      documentElement: { dataset },
      createElement: () => ({}),
      head: { appendChild: (meta: object) => metas.push(meta) },
    },
  })
  return { theme: dataset.theme, metas }
}

describe("theme preference", () => {
  it("falls back to System for missing or unknown values", () => {
    for (const value of [null, undefined, "", "system", "blue", 1])
      expect(parseThemePreference(value)).toBe("system")
    expect(parseThemePreference("light")).toBe("light")
    expect(parseThemePreference("dark")).toBe("dark")
  })

  it("lets an explicit choice override the device", () => {
    expect(resolveTheme("system", true)).toBe("dark")
    expect(resolveTheme("system", false)).toBe("light")
    expect(resolveTheme("light", true)).toBe("light")
    expect(resolveTheme("dark", false)).toBe("dark")
  })
})

describe("inline theme script", () => {
  it("agrees with the app for every stored value and device setting", () => {
    for (const stored of [null, "system", "light", "dark", "blue"]) {
      for (const systemDark of [true, false]) {
        const theme = resolveTheme(parseThemePreference(stored), systemDark)
        expect(runInitScript(stored, systemDark)).toEqual({
          theme,
          metas: [{ name: "theme-color", content: THEME_COLORS[theme] }],
        })
      }
    }
  })

  it("follows the device when browser storage is blocked", () => {
    expect(runInitScript(new Error("blocked"), true).theme).toBe("dark")
    expect(runInitScript(new Error("blocked"), false).theme).toBe("light")
  })
})

const css = readFileSync(
  new URL("../../src/app/globals.css", import.meta.url),
  "utf8",
)

function readTokens(block: RegExp): Record<string, string> {
  return Object.fromEntries(
    [...css.match(block)![1].matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map(
      (match) => [match[1], match[2]],
    ),
  )
}

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const channel = parseInt(hex.slice(start, start + 2), 16) / 255
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastOf(tokens: Record<string, string>) {
  return (a: string, b: string) => {
    const [low, high] = [luminance(tokens[a]), luminance(tokens[b])].sort(
      (x, y) => x - y,
    )
    return (high + 0.05) / (low + 0.05)
  }
}

const surfaces = [
  "background",
  "card",
  "popover",
  "app",
  "sidebar",
  "paper",
  "wash",
  "well",
  "muted",
  "accent",
  "tint",
]

describe("light palette", () => {
  const contrast = contrastOf(readTokens(/^:root \{\n([\s\S]*?)^\}/m))

  it("meets WCAG AA for grey text", () => {
    for (const [text, surface] of [
      ...[...surfaces, "secondary"].map((name) => ["muted-foreground", name]),
      ["tint-foreground", "tint-soft"],
    ])
      expect(
        contrast(text, surface),
        `${text} on ${surface}`,
      ).toBeGreaterThanOrEqual(4.5)
  })
})

describe("dark palette", () => {
  const tokens = readTokens(/^\[data-theme="dark"\] \{\n([\s\S]*?)^\}/m)
  const contrast = contrastOf(tokens)

  it("meets WCAG AA for text", () => {
    for (const text of ["foreground", "muted-foreground", "primary"])
      for (const surface of surfaces)
        expect(
          contrast(text, surface),
          `${text} on ${surface}`,
        ).toBeGreaterThanOrEqual(4.5)
    for (const [text, surface] of [
      ["primary-foreground", "primary"],
      ["secondary-foreground", "secondary"],
      ["accent-foreground", "accent"],
      ["destructive-foreground", "destructive"],
      ["destructive", "background"],
      ["destructive", "popover"],
      ["destructive", "accent"],
      ["destructive", "danger"],
      ["primary", "tint-strong"],
      ["primary", "secondary"],
      ["primary", "pill"],
      ["tint-foreground", "tint-soft"],
      ["avatar-foreground", "avatar"],
      ["note-foreground", "note"],
      ["sketch-yellow-text", "sketch-yellow-fill"],
      ["sketch-lilac-text", "sketch-lilac-fill"],
      ["sketch-violet-text", "sketch-violet-fill"],
      ["sketch-green-text", "sketch-green-fill"],
      ["sketch-amber-text", "sketch-amber-fill"],
    ])
      expect(
        contrast(text, surface),
        `${text} on ${surface}`,
      ).toBeGreaterThanOrEqual(4.5)
  })

  it("meets WCAG AA for control outlines and focus rings", () => {
    for (const line of ["input", "ring"])
      for (const surface of ["background", "card", "app", "paper", "muted"])
        expect(
          contrast(line, surface),
          `${line} on ${surface}`,
        ).toBeGreaterThanOrEqual(3)
  })

  it("uses the app background as the browser colour", () => {
    expect(THEME_COLORS.dark).toBe(tokens.app)
  })
})
