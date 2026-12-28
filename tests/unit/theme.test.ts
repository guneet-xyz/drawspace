import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import { describe, expect, it } from "vitest"

import { buttonVariants } from "../../src/components/ui/button"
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

const readSource = (path: string) =>
  readFileSync(new URL(`../../src/${path}`, import.meta.url), "utf8")
const css = readSource("app/globals.css")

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

/** The colour seen when a token shows through to the surface behind it. */
function blend(over: string, under: string, opacity: number) {
  const channels = [1, 3, 5].map((start) => {
    const [top, bottom] = [over, under].map((hex) =>
      parseInt(hex.slice(start, start + 2), 16),
    )
    return Math.round(top * opacity + bottom * (1 - opacity))
  })
  return `#${channels.map((c) => c.toString(16).padStart(2, "0")).join("")}`
}

function hslToHex(h: number, s: number, l: number) {
  const channels = [0, 8, 4].map((n) => {
    const k = (n + h / 30) % 12
    const swing = (s / 100) * Math.min(l / 100, 1 - l / 100)
    const value = l / 100 - swing * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(value * 255)
  })
  return `#${channels.map((c) => c.toString(16).padStart(2, "0")).join("")}`
}

/** Sonner's own light colours, with ours on top. */
function readToastTokens(tokens: Record<string, string>) {
  const sonner = readFileSync(
    new URL("../../node_modules/sonner/dist/styles.css", import.meta.url),
    "utf8",
  )
  const light = sonner.match(
    /^\[data-sonner-toaster\]\[data-sonner-theme='light'\] \{\n([\s\S]*?)^\}/m,
  )![1]
  const ours = css.match(
    /^:root \[data-sonner-toaster\]\[data-sonner-theme="light"\] \{\n([\s\S]*?)^\}/m,
  )![1]
  const hover = sonner.match(/--gray2: .*;/)![0]
  return Object.fromEntries([
    ...[
      ...`${hover}${light}`.matchAll(
        /--([\w-]+): hsl\(([\d.]+), ([\d.]+)%, ([\d.]+)%\);/g,
      ),
    ].map(([, name, h, s, l]) => [name, hslToHex(+h, +s, +l)]),
    ...[
      ...ours.matchAll(/--([\w-]+): (?:(#[0-9a-f]{6})|var\(--([\w-]+)\));/g),
    ].map(([, name, hex, token]) => [name, hex ?? tokens[token]]),
  ]) as Record<string, string>
}

/** Reads a class such as `hover:bg-destructive/90` as a token and opacity. */
function readClass(classes: string, name: string) {
  const [, token, percent] = classes.match(
    new RegExp(`(?:^|[\\s"])${name}-([a-z-]+)(?:/(\\d+))?(?=[\\s"]|$)`),
  )!
  return { token, opacity: Number(percent ?? 100) / 100 }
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
  const tokens: Record<string, string> = {
    ...readTokens(/^:root \{\n([\s\S]*?)^\}/m),
    danger: "#fef2f2", // oklch(97.1% 0.013 17.38)
  }
  const contrast = contrastOf(tokens)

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

  it("meets WCAG AA for violet, red and brown text", () => {
    for (const [text, ...on] of [
      ["primary", "background", "app", "paper", "wash", "muted", "tint-soft"],
      ["primary-strong", "tint-strong", "tint", "pill", "secondary"],
      ["avatar-foreground", "avatar"],
      ["destructive", "background", "popover", "accent", "danger"],
      ["note-foreground", "note"],
    ])
      for (const surface of on)
        expect(
          contrast(text, surface),
          `${text} on ${surface}`,
        ).toBeGreaterThanOrEqual(4.5)
  })

  it("meets WCAG AA for main and delete buttons, also on hover", () => {
    for (const variant of ["default", "destructive"] as const) {
      const classes = buttonVariants({ variant })
      const text = `${readClass(classes, "bg").token}-foreground`
      for (const name of ["bg", "hover:bg"]) {
        const { token, opacity } = readClass(classes, name)
        const fill = blend(tokens[token], tokens.background, opacity)
        expect(
          contrastOf({ ...tokens, fill })(text, "fill"),
          `${variant} button, ${name}`,
        ).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it("meets WCAG AA for notifications, also when hovering over close", () => {
    const toast = contrastOf(readToastTokens(tokens))
    for (const type of ["success", "info", "warning", "error"])
      for (const surface of [`${type}-bg`, "gray2"])
        expect(
          toast(`${type}-text`, surface),
          `${type}-text on ${surface}`,
        ).toBeGreaterThanOrEqual(4.5)
  })

  it("meets WCAG AA for the large 404", () => {
    const [classes] =
      readSource("app/not-found.tsx").match(/"[^"]*text-6xl.*"/)!
    const { token, opacity } = readClass(classes, "text")
    // Browsers draw see-through text up to 1% fainter than its opacity.
    const text = blend(tokens[token], tokens.wash, opacity - 0.01)
    expect(
      contrastOf({ ...tokens, text })("text", "wash"),
    ).toBeGreaterThanOrEqual(3)
  })
})

describe("dark palette", () => {
  const tokens = readTokens(/^\[data-theme="dark"\] \{\n([\s\S]*?)^\}/m)
  const contrast = contrastOf(tokens)

  it("meets WCAG AA for text", () => {
    for (const text of [
      "foreground",
      "muted-foreground",
      "primary",
      "primary-strong",
    ])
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
      ["primary-strong", "tint-strong"],
      ["primary-strong", "secondary"],
      ["primary-strong", "pill"],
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
