import { beforeEach, describe, expect, it, vi } from "vitest"

import { hashToken, token } from "../../src/lib/crypto"
import { confirmPasswordReset } from "../../src/lib/email-auth"

const { sqlMock, txMock, hashPasswordMock, consumeRateLimitMock } = vi.hoisted(
  () => {
    const txMock = vi.fn()
    const sqlMock = Object.assign(vi.fn(), {
      begin: vi.fn(
        async (fn: (tx: typeof txMock) => Promise<unknown>) => await fn(txMock),
      ),
    })
    const hashPasswordMock = vi.fn(async () => "hashed:password")
    const consumeRateLimitMock = vi.fn(async () => true)
    return { sqlMock, txMock, hashPasswordMock, consumeRateLimitMock }
  },
)

vi.mock("server-only", () => ({}))
vi.mock("@/lib/db", () => ({ sql: sqlMock }))
vi.mock("@/lib/rate-limit", () => ({ consumeRateLimit: consumeRateLimitMock }))
vi.mock("@/lib/crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/crypto")>()
  return { ...actual, hashPassword: hashPasswordMock }
})

beforeEach(() => {
  sqlMock.mockReset()
  sqlMock.begin.mockReset().mockImplementation(async (fn) => fn(txMock))
  txMock.mockReset()
  hashPasswordMock.mockReset().mockResolvedValue("hashed:password")
  consumeRateLimitMock.mockReset().mockResolvedValue(true)
})

describe("confirmPasswordReset", () => {
  it("rejects malformed tokens without querying the database, rate-limiting, or hashing", async () => {
    expect(
      await confirmPasswordReset("not-a-valid-token", "new-password"),
    ).toEqual({ status: "invalid" })
    expect(sqlMock).not.toHaveBeenCalled()
    expect(consumeRateLimitMock).not.toHaveBeenCalled()
    expect(sqlMock.begin).not.toHaveBeenCalled()
    expect(hashPasswordMock).not.toHaveBeenCalled()
  })

  it("returns invalid without rate-limiting or hashing when no valid unexpired reset token exists", async () => {
    const value = token()
    sqlMock.mockResolvedValueOnce([])

    expect(await confirmPasswordReset(value, "brand-new-password")).toEqual({
      status: "invalid",
    })

    expect(sqlMock).toHaveBeenCalledTimes(1)
    const [strings, ...params] = sqlMock.mock.calls[0]
    const query = strings.join("?")
    expect(query).toContain("SELECT 1 FROM email_tokens")
    expect(query).toContain("purpose = 'password_reset'")
    expect(query).toContain("expires_at > now()")
    expect(params).toEqual([hashToken(value)])
    expect(consumeRateLimitMock).not.toHaveBeenCalled()
    expect(hashPasswordMock).not.toHaveBeenCalled()
    expect(sqlMock.begin).not.toHaveBeenCalled()
  })

  it("returns limited without hashing when a valid token exceeds its per-token rate limit", async () => {
    const value = token()
    sqlMock.mockResolvedValueOnce([{ "?column?": 1 }])
    consumeRateLimitMock.mockResolvedValueOnce(false)

    expect(await confirmPasswordReset(value, "brand-new-password")).toEqual({
      status: "limited",
    })

    expect(consumeRateLimitMock).toHaveBeenCalledWith(
      `email-confirm-token:${hashToken(value)}`,
      3,
      900,
    )
    expect(hashPasswordMock).not.toHaveBeenCalled()
    expect(sqlMock.begin).not.toHaveBeenCalled()
  })

  it("pre-checks, enforces per-token rate limit, hashes outside the transaction, then consumes and updates atomically", async () => {
    const value = token()
    const events: string[] = []
    const expectedUser = {
      id: "user-1",
      name: "Test Person",
      email: "person@example.com",
    }

    sqlMock.mockImplementationOnce(async () => {
      events.push("precheck")
      return [{ "?column?": 1 }]
    })
    consumeRateLimitMock.mockImplementationOnce(async () => {
      events.push("rateLimit")
      return true
    })
    hashPasswordMock.mockImplementationOnce(async () => {
      events.push("hashPassword")
      return "salted:hash"
    })
    sqlMock.begin.mockImplementationOnce(async (fn) => {
      events.push("begin")
      return fn(txMock)
    })
    txMock
      .mockResolvedValueOnce([
        { user_id: expectedUser.id, email: expectedUser.email },
      ])
      .mockResolvedValueOnce([expectedUser])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])

    const result = await confirmPasswordReset(value, "brand-new-password")

    expect(result).toEqual({ status: "ok", user: expectedUser })
    expect(events).toEqual(["precheck", "rateLimit", "hashPassword", "begin"])
    expect(consumeRateLimitMock).toHaveBeenCalledWith(
      `email-confirm-token:${hashToken(value)}`,
      3,
      900,
    )
    expect(hashPasswordMock).toHaveBeenCalledWith("brand-new-password")
    expect(txMock).toHaveBeenCalledTimes(4)
  })

  it("handles a concurrent consumption race safely inside the transaction", async () => {
    const value = token()
    sqlMock.mockResolvedValueOnce([{ "?column?": 1 }])
    txMock.mockResolvedValueOnce([])

    expect(await confirmPasswordReset(value, "brand-new-password")).toEqual({
      status: "invalid",
    })

    expect(consumeRateLimitMock).toHaveBeenCalledTimes(1)
    expect(hashPasswordMock).toHaveBeenCalledTimes(1)
    expect(sqlMock.begin).toHaveBeenCalledTimes(1)
    expect(txMock).toHaveBeenCalledTimes(1)
  })
})
