import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { POST as confirmPost } from "../../src/app/api/auth/discord/confirm/route"
import { createSession } from "../../src/lib/auth"
import { DiscordError } from "../../src/lib/discord"
import { confirmDiscordEmailLink } from "../../src/lib/discord-email-link"

vi.mock("server-only", () => ({}))
vi.mock("@/lib/auth", () => ({ createSession: vi.fn() }))
vi.mock("@/lib/discord-email-link", () => ({
  confirmDiscordEmailLink: vi.fn(),
}))

const origin = "http://localhost:3312"

function streamedRequest(
  stream: ReadableStream<Uint8Array>,
  extraHeaders: Record<string, string> = {},
) {
  return new NextRequest(`${origin}/api/auth/discord/confirm`, {
    method: "POST",
    headers: {
      origin,
      "content-type": "application/x-www-form-urlencoded",
      ...extraHeaders,
    },
    body: stream,
    duplex: "half",
  } as ConstructorParameters<typeof NextRequest>[1])
}

beforeEach(() => {
  vi.stubEnv("APP_URL", origin)
  vi.mocked(createSession).mockReset().mockResolvedValue(undefined)
  vi.mocked(confirmDiscordEmailLink).mockReset()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("POST /api/auth/discord/confirm body limit", () => {
  it("cancels and rejects chunked streams exceeding 4096 bytes without Content-Length", async () => {
    const totalChunks = 20
    const chunk = new Uint8Array(1024).fill(0x61)
    let pulled = 0
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled++
          if (pulled > totalChunks) {
            controller.close()
            return
          }
          controller.enqueue(chunk)
        },
        cancel() {
          cancelled = true
        },
      },
      { highWaterMark: 0 },
    )

    const req = streamedRequest(stream)
    expect(req.headers.get("content-length")).toBeNull()

    const res = await confirmPost(req)
    expect(res.status).toBe(413)
    expect(cancelled).toBe(true)
    expect(pulled).toBe(5)
    expect(pulled).toBeLessThan(totalChunks)
    expect(confirmDiscordEmailLink).not.toHaveBeenCalled()
    expect(createSession).not.toHaveBeenCalled()
  })

  it("rejects Content-Length > 4096 on the fast path without pulling chunks", async () => {
    let pulled = 0
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled++
          controller.enqueue(new Uint8Array(16).fill(0x61))
          controller.close()
        },
      },
      { highWaterMark: 0 },
    )

    const res = await confirmPost(
      streamedRequest(stream, { "content-length": "4097" }),
    )
    expect(res.status).toBe(413)
    expect(pulled).toBe(0)
    expect(confirmDiscordEmailLink).not.toHaveBeenCalled()
  })

  it("handles null/empty request bodies cleanly", async () => {
    vi.mocked(confirmDiscordEmailLink).mockRejectedValueOnce(
      new DiscordError("link_expired"),
    )
    const req = new NextRequest(`${origin}/api/auth/discord/confirm`, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/x-www-form-urlencoded",
      },
    })
    expect(req.body).toBeNull()

    const res = await confirmPost(req)
    expect(res.status).toBe(303)
    expect(res.headers.get("location")).toBe(
      `${origin}/login?discord_error=link_expired`,
    )
    expect(confirmDiscordEmailLink).toHaveBeenCalledWith("", false)
  })

  it("decodes multi-byte UTF-8 split across chunks and accepts exact 4096-byte bodies", async () => {
    vi.mocked(confirmDiscordEmailLink).mockResolvedValueOnce({
      id: "user-1",
      name: "Person",
      email: "person@example.com",
    })
    const encoder = new TextEncoder()
    const payload = encoder.encode(
      `note=héllo🔥&token=valid-token-value&disablePassword=on&pad=`,
    )
    const full = new Uint8Array(4096)
    full.set(payload)
    full.fill(0x78, payload.byteLength)

    // Split right in the middle of the 4-byte emoji UTF-8 sequence.
    const splitAt = encoder.encode("note=héllo").byteLength + 2
    const chunks = [full.subarray(0, splitAt), full.subarray(splitAt)]
    let index = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (index < chunks.length) {
          controller.enqueue(chunks[index++])
        } else {
          controller.close()
        }
      },
    })

    const res = await confirmPost(streamedRequest(stream))
    expect(res.status).toBe(303)
    expect(res.headers.get("location")).toBe(
      `${origin}/app/settings?discord_connected=true`,
    )
    expect(confirmDiscordEmailLink).toHaveBeenCalledWith(
      "valid-token-value",
      true,
    )
    expect(createSession).toHaveBeenCalledWith("user-1")
  })
})
