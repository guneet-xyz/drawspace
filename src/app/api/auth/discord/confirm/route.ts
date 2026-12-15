import { NextRequest, NextResponse } from "next/server"

import { createSession } from "@/lib/auth"
import { appOrigin, DiscordError } from "@/lib/discord"
import { confirmDiscordEmailLink } from "@/lib/discord-email-link"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 4096

class BodyTooLargeError extends Error {}

async function readBoundedBody(
  req: NextRequest,
  limit: number,
): Promise<string> {
  if (Number(req.headers.get("content-length")) > limit)
    throw new BodyTooLargeError()
  const reader = req.body?.getReader()
  if (!reader) return ""
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.byteLength === 0) continue
      size += value.byteLength
      if (size > limit) {
        await reader.cancel()
        throw new BodyTooLargeError()
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return new TextDecoder().decode(Buffer.concat(chunks, size))
}

const redirect = (path: string) => {
  const response = NextResponse.redirect(new URL(path, appOrigin()), 303)
  response.headers.set("Cache-Control", "no-store")
  return response
}

export async function POST(req: NextRequest) {
  // Email links only render a page; consuming the token needs a same-origin
  // form submission, so link scanners and cross-site posts can't use it.
  if (req.headers.get("origin") !== appOrigin())
    return NextResponse.json(
      { error: "Request origin is not allowed." },
      { status: 403 },
    )
  if (
    !req.headers
      .get("content-type")
      ?.startsWith("application/x-www-form-urlencoded")
  )
    return NextResponse.json({ error: "Invalid request." }, { status: 400 })
  try {
    const body = await readBoundedBody(req, MAX_BODY_BYTES)
    const form = new URLSearchParams(body)
    const user = await confirmDiscordEmailLink(
      form.get("token") ?? "",
      form.get("disablePassword") === "on",
    )
    await createSession(user.id)
    return redirect("/app/settings?discord_connected=true")
  } catch (error) {
    if (error instanceof BodyTooLargeError)
      return NextResponse.json(
        { error: "Request body is too large." },
        { status: 413 },
      )
    const code = error instanceof DiscordError ? error.code : "failed"
    return redirect(`/login?discord_error=${code}`)
  }
}
