import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

const read = (path: string) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8")

describe("brand logo", () => {
  it("matches the Bezier Anchor Monogram geometry and palette from public/favicon.svg", () => {
    const favicon = read("public/favicon.svg")
    const logo = read("src/components/logo.tsx")

    for (const token of [
      "#6960d7",
      "#5149ae",
      "#fbfaf8",
      "#e4dffc",
      "M45 30.5a14 14 0 0 1-14 14H19.5v-28H31",
      'cx="40.9"',
      'cy="20.6"',
      'r="4.4"',
    ]) {
      expect(favicon).toContain(token)
      expect(logo).toContain(token)
    }

    expect(logo).toContain('aria-hidden="true"')
    expect(logo).not.toMatch(/\bid="[^"]+"/)
  })
})
