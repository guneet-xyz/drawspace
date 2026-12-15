import { NextRequest, NextResponse } from "next/server"

import { getUser } from "@/lib/auth"
import { getDrawingThumbnail } from "@/lib/data"
import { idSchema } from "@/lib/validation"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const PNG_DATA_URL_PREFIX = "data:image/png;base64,"
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/
const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
])

const notFound = () =>
  new NextResponse(null, {
    status: 404,
    headers: { "Cache-Control": "no-store" },
  })

function decodePngDataUrl(dataUrl: string): Buffer | null {
  if (!dataUrl.startsWith(PNG_DATA_URL_PREFIX)) return null
  const payload = dataUrl.slice(PNG_DATA_URL_PREFIX.length)
  if (
    payload.length === 0 ||
    payload.length % 4 !== 0 ||
    !BASE64_PATTERN.test(payload)
  ) {
    return null
  }
  const bytes = Buffer.from(payload, "base64")
  if (
    bytes.byteLength < PNG_SIGNATURE.byteLength ||
    !bytes.subarray(0, PNG_SIGNATURE.byteLength).equals(PNG_SIGNATURE)
  ) {
    return null
  }
  return bytes
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const user = await getUser()
  if (!user) {
    return NextResponse.json(
      { error: "Please sign in to continue." },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    )
  }

  const { id } = await context.params
  if (!idSchema.safeParse(id).success) return notFound()

  const row = await getDrawingThumbnail(id, user.id)
  if (!row || !row.thumbnail) return notFound()

  const bytes = decodePngDataUrl(row.thumbnail)
  if (!bytes) return notFound()

  const requestedVersion = new URL(req.url).searchParams.get("v")
  const cacheControl =
    requestedVersion === String(row.version)
      ? "private, max-age=31536000, immutable"
      : "private, no-cache"

  return new NextResponse(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Content-Length": String(bytes.byteLength),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": cacheControl,
    },
  })
}
