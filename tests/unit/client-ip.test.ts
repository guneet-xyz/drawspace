import { afterEach, describe, expect, it, vi } from "vitest"

import { getClientIp } from "../../src/lib/client-ip"

vi.mock("server-only", () => ({}))

function requestWithHeader(forwardedFor?: string) {
  const headers = new Headers()
  if (forwardedFor !== undefined) headers.set("x-forwarded-for", forwardedFor)
  return { headers }
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("getClientIp", () => {
  it("ignores X-Forwarded-For when TRUST_PROXY is unset", () => {
    vi.stubEnv("TRUST_PROXY", undefined)
    expect(getClientIp(requestWithHeader("1.2.3.4"))).toBeNull()
    expect(getClientIp(requestWithHeader("1.2.3.4, 5.6.7.8"))).toBeNull()
  })

  it("ignores X-Forwarded-For when TRUST_PROXY is not strictly 'true'", () => {
    for (const value of ["false", "1", "TRUE", "yes", ""]) {
      vi.stubEnv("TRUST_PROXY", value)
      expect(getClientIp(requestWithHeader("5.6.7.8"))).toBeNull()
    }
  })

  it("extracts the rightmost trimmed IP when TRUST_PROXY=true", () => {
    vi.stubEnv("TRUST_PROXY", "true")
    expect(getClientIp(requestWithHeader("1.2.3.4, 5.6.7.8"))).toBe("5.6.7.8")
    expect(
      getClientIp(requestWithHeader("10.0.0.1, 1.2.3.4,  5.6.7.8  ")),
    ).toBe("5.6.7.8")
    expect(getClientIp(requestWithHeader("  203.0.113.10  "))).toBe(
      "203.0.113.10",
    )
    expect(getClientIp(requestWithHeader("1.2.3.4, 5.6.7.8, , "))).toBe(
      "5.6.7.8",
    )
    expect(getClientIp(requestWithHeader("2001:db8::1, 2001:db8::2"))).toBe(
      "2001:db8::2",
    )
  })

  it("returns null when TRUST_PROXY=true and X-Forwarded-For is missing or empty", () => {
    vi.stubEnv("TRUST_PROXY", "true")
    expect(getClientIp(requestWithHeader())).toBeNull()
    expect(getClientIp(requestWithHeader(""))).toBeNull()
    expect(getClientIp(requestWithHeader("   "))).toBeNull()
    expect(getClientIp(requestWithHeader(" , , "))).toBeNull()
  })
})
