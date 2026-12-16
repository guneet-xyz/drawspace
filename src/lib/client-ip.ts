import "server-only"

/**
 * Extracts the client IP from `X-Forwarded-For` when `TRUST_PROXY=true`.
 *
 * Uses the rightmost non-empty entry because a single trusted reverse proxy
 * (such as Caddy, Traefik, or Nginx) appends the real peer IP to any header
 * value supplied by the client. Returns `null` when proxy headers are not
 * trusted or when no valid header entry is present.
 */
export function getClientIp(request: Pick<Request, "headers">): string | null {
  if (process.env.TRUST_PROXY !== "true") return null
  const forwardedFor = request.headers.get("x-forwarded-for")
  if (!forwardedFor) return null
  const entries = forwardedFor
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
  return entries.at(-1) ?? null
}
