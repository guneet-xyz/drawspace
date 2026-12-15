import "server-only"

import { sql } from "@/lib/db"

export const RATE_LIMIT_CLEANUP_INTERVAL_MS = 5 * 60 * 1000

let lastCleanupAt: number | null = null
let cleanupInFlight = false

/** Resets in-memory cleanup throttle state (intended for tests). */
export function resetRateLimitCleanupState() {
  lastCleanupAt = null
  cleanupInFlight = false
}

/** Deletes expired rate-limit rows at most once per cleanup interval. */
export async function maybeCleanupExpiredRateLimits(now = Date.now()) {
  if (cleanupInFlight) return false
  if (
    lastCleanupAt !== null &&
    now - lastCleanupAt < RATE_LIMIT_CLEANUP_INTERVAL_MS
  ) {
    return false
  }

  cleanupInFlight = true
  lastCleanupAt = now
  try {
    await sql`DELETE FROM rate_limits WHERE resets_at < now() - interval '1 day'`
  } catch {
    // Cleanup is best-effort and must not disrupt rate-limit enforcement.
  } finally {
    cleanupInFlight = false
  }
  return true
}

/** Counts an attempt and returns false once `max` attempts occur in the window. */
export async function consumeRateLimit(
  key: string,
  max: number,
  seconds: number,
) {
  const [row] = await sql`
    INSERT INTO rate_limits (key, attempts, resets_at) VALUES (${key}, 1, now() + ${seconds} * interval '1 second')
    ON CONFLICT (key) DO UPDATE SET
      attempts = CASE WHEN rate_limits.resets_at < now() THEN 1 ELSE rate_limits.attempts + 1 END,
      resets_at = CASE WHEN rate_limits.resets_at < now() THEN now() + ${seconds} * interval '1 second' ELSE rate_limits.resets_at END
    RETURNING attempts
  `
  await maybeCleanupExpiredRateLimits()
  return row.attempts <= max
}
