import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  consumeRateLimit,
  RATE_LIMIT_CLEANUP_INTERVAL_MS,
  resetRateLimitCleanupState,
} from "../../src/lib/rate-limit"

const sqlMock = vi.hoisted(() => vi.fn())

vi.mock("server-only", () => ({}))
vi.mock("@/lib/db", () => ({ sql: sqlMock }))

function queryText(call: unknown[]) {
  return (call[0] as TemplateStringsArray).join(" ").trim()
}

function deleteCalls() {
  return sqlMock.mock.calls.filter((call) =>
    queryText(call).startsWith("DELETE FROM rate_limits"),
  )
}

function insertCalls() {
  return sqlMock.mock.calls.filter((call) =>
    queryText(call).startsWith("INSERT INTO rate_limits"),
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"))
  resetRateLimitCleanupState()
  sqlMock.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe("rate-limit cleanup throttling", () => {
  it("does not issue a DELETE on every rapid consumeRateLimit call and resumes after the interval", async () => {
    let attempts = 0
    sqlMock.mockImplementation(async (strings: TemplateStringsArray) => {
      const text = strings.join(" ").trim()
      if (text.startsWith("INSERT INTO rate_limits")) {
        attempts++
        return [{ attempts }]
      }
      return []
    })

    expect(await consumeRateLimit("login:a", 3, 60)).toBe(true)
    expect(await consumeRateLimit("login:a", 3, 60)).toBe(true)
    expect(await consumeRateLimit("login:a", 3, 60)).toBe(true)
    expect(await consumeRateLimit("login:a", 3, 60)).toBe(false)

    expect(insertCalls()).toHaveLength(4)
    expect(deleteCalls()).toHaveLength(1)

    vi.advanceTimersByTime(RATE_LIMIT_CLEANUP_INTERVAL_MS - 1)
    expect(await consumeRateLimit("login:a", 3, 60)).toBe(false)
    expect(deleteCalls()).toHaveLength(1)

    vi.advanceTimersByTime(1)
    expect(await consumeRateLimit("login:a", 3, 60)).toBe(false)
    expect(deleteCalls()).toHaveLength(2)

    expect(await consumeRateLimit("login:a", 3, 60)).toBe(false)
    expect(deleteCalls()).toHaveLength(2)
  })

  it("prevents concurrent cleanup stampedes without blocking rate-limit enforcement", async () => {
    let releaseDelete!: () => void
    const deleteGate = new Promise<void>((resolve) => {
      releaseDelete = resolve
    })
    let attempts = 0
    sqlMock.mockImplementation(async (strings: TemplateStringsArray) => {
      const text = strings.join(" ").trim()
      if (text.startsWith("INSERT INTO rate_limits")) {
        attempts++
        return [{ attempts }]
      }
      await deleteGate
      return []
    })

    const first = consumeRateLimit("login:concurrent", 2, 60)
    const second = consumeRateLimit("login:concurrent", 2, 60)
    const third = consumeRateLimit("login:concurrent", 2, 60)

    expect(await second).toBe(true)
    expect(await third).toBe(false)
    expect(deleteCalls()).toHaveLength(1)

    releaseDelete()
    expect(await first).toBe(true)
    expect(deleteCalls()).toHaveLength(1)
  })

  it("preserves rate-limit enforcement when cleanup fails and retries after the interval", async () => {
    let attempts = 0
    sqlMock.mockImplementation(async (strings: TemplateStringsArray) => {
      const text = strings.join(" ").trim()
      if (text.startsWith("INSERT INTO rate_limits")) {
        attempts++
        return [{ attempts }]
      }
      throw new Error("transient delete failure")
    })

    expect(await consumeRateLimit("login:err", 1, 60)).toBe(true)
    expect(await consumeRateLimit("login:err", 1, 60)).toBe(false)
    expect(deleteCalls()).toHaveLength(1)

    vi.advanceTimersByTime(RATE_LIMIT_CLEANUP_INTERVAL_MS)
    expect(await consumeRateLimit("login:err", 1, 60)).toBe(false)
    expect(deleteCalls()).toHaveLength(2)
  })
})
