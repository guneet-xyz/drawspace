import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"

import { token } from "../../src/lib/crypto"
import { sql } from "../../src/lib/db"
import {
  consumeRateLimit,
  resetRateLimitCleanupState,
} from "../../src/lib/rate-limit"

vi.mock("server-only", () => ({}))

const prefix = `rate-limit-test-${token().slice(0, 10).toLowerCase()}`
let sequence = 0

function testKey(label: string) {
  sequence++
  return `${prefix}:${label}:${sequence}`
}

beforeEach(() => {
  resetRateLimitCleanupState()
})

afterAll(async () => {
  await sql`DELETE FROM rate_limits WHERE key LIKE ${`${prefix}%`}`
  await sql.end()
})

describe("rate_limits table and consumeRateLimit", () => {
  it("has the rate_limits_resets_idx index on rate_limits(resets_at)", async () => {
    const [index] = await sql<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef
      FROM pg_indexes
      WHERE schemaname = current_schema()
        AND tablename = 'rate_limits'
        AND indexname = 'rate_limits_resets_idx'
    `
    expect(index).toBeDefined()
    expect(index.indexdef).toMatch(
      /ON .*rate_limits USING btree \(resets_at\)/i,
    )
  })

  it("counts attempts, blocks once max is exceeded, and resets after window expiry", async () => {
    const key = testKey("window")

    expect(await consumeRateLimit(key, 2, 60)).toBe(true)
    expect(await consumeRateLimit(key, 2, 60)).toBe(true)
    expect(await consumeRateLimit(key, 2, 60)).toBe(false)

    await sql`
      UPDATE rate_limits
      SET resets_at = now() - interval '1 second'
      WHERE key = ${key}
    `

    expect(await consumeRateLimit(key, 2, 60)).toBe(true)
    const [afterReset] = await sql<{ attempts: number }[]>`
      SELECT attempts FROM rate_limits WHERE key = ${key}
    `
    expect(afterReset.attempts).toBe(1)
    expect(await consumeRateLimit(key, 2, 60)).toBe(true)
    expect(await consumeRateLimit(key, 2, 60)).toBe(false)
  })

  it("prunes stale expired rows older than 1 day when cleanup triggers while keeping recent rows", async () => {
    const staleKey = testKey("stale")
    const recentExpiredKey = testKey("recent-expired")
    const triggerKey = testKey("trigger")

    await sql`
      INSERT INTO rate_limits (key, attempts, resets_at) VALUES
        (${staleKey}, 4, now() - interval '2 days'),
        (${recentExpiredKey}, 2, now() - interval '1 hour')
    `

    expect(await consumeRateLimit(triggerKey, 5, 60)).toBe(true)

    const remaining = await sql<{ key: string }[]>`
      SELECT key FROM rate_limits
      WHERE key IN (${staleKey}, ${recentExpiredKey}, ${triggerKey})
      ORDER BY key
    `
    expect(remaining.map((row) => row.key)).toEqual(
      [recentExpiredKey, triggerKey].sort(),
    )
  })
})
