import { randomUUID } from "node:crypto"
import { NextRequest } from "next/server"
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { GET as apiGet } from "../../src/app/api/[...path]/route"
import { GET as thumbnailGet } from "../../src/app/api/drawings/[id]/thumbnail/route"
import { getUser } from "../../src/lib/auth"
import { hashPassword, token } from "../../src/lib/crypto"
import {
  DEFAULT_DRAWINGS_LIMIT,
  getDrawings,
  getDrawingThumbnail,
  MAX_DRAWINGS_LIMIT,
  MAX_DRAWINGS_OFFSET,
} from "../../src/lib/data"
import { sql } from "../../src/lib/db"
import type { DrawingsPage, Role } from "../../src/lib/types"

vi.mock("server-only", () => ({}))
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set() {}, delete() {} }),
}))
vi.mock("@/lib/auth", () => ({
  getUser: vi.fn(async () => null),
  createSession: vi.fn(),
  SESSION_COOKIE: "drawspace_session",
}))

const origin = "http://localhost:3318"
const prefix = `drawings-list-test-${token().slice(0, 10).toLowerCase()}`
let sequence = 0

// Valid 1x1 transparent PNG
const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
const SAMPLE_PNG_BYTES = Buffer.from(SAMPLE_PNG_BASE64, "base64")
const SAMPLE_PNG_DATA_URL = `data:image/png;base64,${SAMPLE_PNG_BASE64}`

const createdUserIds: string[] = []
const createdWorkspaceIds: string[] = []

function address(label = "user") {
  sequence++
  return `${prefix}-${label}-${sequence}@example.com`
}

async function createUser(name: string) {
  const [user] = await sql<{ id: string; name: string; email: string }[]>`
    INSERT INTO users (name, email, password_hash)
    VALUES (${name}, ${address()}, ${await hashPassword("test-password-only")})
    RETURNING id, name, email
  `
  createdUserIds.push(user.id)
  return user
}

async function createWorkspace(ownerId: string, name = "Drawings Workspace") {
  const [workspace] = await sql<{ id: string; name: string }[]>`
    INSERT INTO workspaces (name) VALUES (${name}) RETURNING id, name
  `
  await sql`
    INSERT INTO memberships (workspace_id, user_id, role)
    VALUES (${workspace.id}, ${ownerId}, 'owner')
  `
  createdWorkspaceIds.push(workspace.id)
  return workspace
}

async function addMember(workspaceId: string, userId: string, role: Role) {
  await sql`
    INSERT INTO memberships (workspace_id, user_id, role)
    VALUES (${workspaceId}, ${userId}, ${role})
  `
}

async function createDrawing(input: {
  workspaceId: string
  createdBy: string
  title: string
  thumbnail?: string | null
  version?: number
  updatedAt?: Date
  favoriteBy?: string[]
}) {
  const [drawing] = await sql<{ id: string; version: number }[]>`
    INSERT INTO drawings (workspace_id, created_by, title, scene, thumbnail, version, updated_at)
    VALUES (
      ${input.workspaceId},
      ${input.createdBy},
      ${input.title},
      ${sql.json({ elements: [], appState: {}, files: {} })},
      ${input.thumbnail ?? null},
      ${input.version ?? 1},
      ${input.updatedAt ?? new Date()}
    )
    RETURNING id, version
  `
  for (const userId of input.favoriteBy ?? []) {
    await sql`
      INSERT INTO favorites (drawing_id, user_id)
      VALUES (${drawing.id}, ${userId})
    `
  }
  return drawing
}

function getWorkspaceDrawings(workspaceId: string, query = "") {
  const path = `workspaces/${workspaceId}/drawings`
  const url = query ? `${origin}/api/${path}?${query}` : `${origin}/api/${path}`
  return apiGet(new NextRequest(url, { method: "GET" }), {
    params: Promise.resolve({ path: path.split("/") }),
  })
}

function getDrawingById(drawingId: string) {
  const path = `drawings/${drawingId}`
  return apiGet(new NextRequest(`${origin}/api/${path}`, { method: "GET" }), {
    params: Promise.resolve({ path: path.split("/") }),
  })
}

function getThumbnail(drawingId: string, query = "") {
  const url = query
    ? `${origin}/api/drawings/${drawingId}/thumbnail?${query}`
    : `${origin}/api/drawings/${drawingId}/thumbnail`
  return thumbnailGet(new NextRequest(url, { method: "GET" }), {
    params: Promise.resolve({ id: drawingId }),
  })
}

beforeEach(() => {
  vi.stubEnv("APP_URL", origin)
  vi.mocked(getUser).mockReset().mockResolvedValue(null)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

afterAll(async () => {
  if (createdWorkspaceIds.length > 0) {
    await sql`DELETE FROM workspaces WHERE id IN ${sql(createdWorkspaceIds)}`
  }
  if (createdUserIds.length > 0) {
    await sql`DELETE FROM users WHERE id IN ${sql(createdUserIds)}`
  }
  await sql.end()
})

describe("getDrawings & GET /api/workspaces/:id/drawings", () => {
  it("has indexes covering favorites(user_id, drawing_id) and drawings name sort order", async () => {
    const [favoritesIdx] = await sql<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef
      FROM pg_indexes
      WHERE schemaname = current_schema()
        AND tablename = 'favorites'
        AND indexname = 'favorites_user_idx'
    `
    expect(favoritesIdx).toBeDefined()
    expect(favoritesIdx.indexdef).toMatch(
      /ON .*favorites USING btree \(user_id, drawing_id\)/i,
    )

    const [drawingsTitleIdx] = await sql<
      { indexname: string; indexdef: string }[]
    >`
      SELECT indexname, indexdef
      FROM pg_indexes
      WHERE schemaname = current_schema()
        AND tablename = 'drawings'
        AND indexname = 'drawings_workspace_title_idx'
    `
    expect(drawingsTitleIdx).toBeDefined()
    expect(drawingsTitleIdx.indexdef).toMatch(
      /ON .*drawings USING btree \(workspace_id, lower\(\(title\)::text\), title, id\)/i,
    )
  })

  it("paginates, filters by favorites and escaped search, sorts deterministically, omits inline thumbnails, and formats ISO updated_at", async () => {
    const owner = await createUser("Owner")
    const outsider = await createUser("Outsider")
    const workspace = await createWorkspace(owner.id)

    const baseTime = new Date("2026-06-01T12:00:00.000Z").getTime()
    const d1 = await createDrawing({
      workspaceId: workspace.id,
      createdBy: owner.id,
      title: "Alpha 100%",
      thumbnail: SAMPLE_PNG_DATA_URL,
      version: 3,
      updatedAt: new Date(baseTime + 1000),
      favoriteBy: [owner.id],
    })
    const d2 = await createDrawing({
      workspaceId: workspace.id,
      createdBy: owner.id,
      title: "Beta 1000",
      thumbnail: null,
      version: 1,
      updatedAt: new Date(baseTime + 2000),
    })
    const d3 = await createDrawing({
      workspaceId: workspace.id,
      createdBy: owner.id,
      title: "charlie flow_chart",
      thumbnail: SAMPLE_PNG_DATA_URL,
      version: 2,
      updatedAt: new Date(baseTime + 3000),
      favoriteBy: [owner.id],
    })
    const d4 = await createDrawing({
      workspaceId: workspace.id,
      createdBy: owner.id,
      title: "Delta flowXchart",
      thumbnail: null,
      version: 1,
      updatedAt: new Date(baseTime + 4000),
    })
    const d5 = await createDrawing({
      workspaceId: workspace.id,
      createdBy: owner.id,
      title: "Echo alpha\\sketch",
      thumbnail: null,
      version: 1,
      updatedAt: new Date(baseTime + 5000),
    })

    // Direct getDrawings pagination (default sort = recent, desc)
    const page1 = await getDrawings(workspace.id, owner.id, {
      limit: 2,
      offset: 0,
    })
    expect(page1.total).toBe(5)
    expect(page1.limit).toBe(2)
    expect(page1.offset).toBe(0)
    expect(page1.hasMore).toBe(true)
    expect(page1.drawings.map((d) => d.id)).toEqual([d5.id, d4.id])

    const page2 = await getDrawings(workspace.id, owner.id, {
      limit: 2,
      offset: 2,
    })
    expect(page2.total).toBe(5)
    expect(page2.hasMore).toBe(true)
    expect(page2.drawings.map((d) => d.id)).toEqual([d3.id, d2.id])

    const page3 = await getDrawings(workspace.id, owner.id, {
      limit: 2,
      offset: 4,
    })
    expect(page3.total).toBe(5)
    expect(page3.hasMore).toBe(false)
    expect(page3.drawings.map((d) => d.id)).toEqual([d1.id])

    // Verify has_thumbnail boolean, strict absence of inline thumbnail, and ISO updated_at
    const all = await getDrawings(workspace.id, owner.id)
    expect(all.limit).toBe(DEFAULT_DRAWINGS_LIMIT)
    expect(all.total).toBe(5)
    expect(all.hasMore).toBe(false)
    const byId = new Map(all.drawings.map((d) => [d.id, d]))
    expect(byId.get(d1.id)?.has_thumbnail).toBe(true)
    expect(byId.get(d2.id)?.has_thumbnail).toBe(false)
    expect(byId.get(d3.id)?.has_thumbnail).toBe(true)
    for (const drawing of all.drawings) {
      expect("thumbnail" in drawing).toBe(false)
      expect(typeof drawing.updated_at).toBe("string")
      expect(drawing.updated_at).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      )
    }

    // Verify GET /api/drawings/:id still preserves thumbnail on DrawingDocument
    vi.mocked(getUser).mockResolvedValue(owner)
    const docRes = await getDrawingById(d1.id)
    expect(docRes.status).toBe(200)
    const doc = (await docRes.json()) as { thumbnail: string | null }
    expect(doc.thumbnail).toBe(SAMPLE_PNG_DATA_URL)

    // Favorites filter via HTTP endpoint
    const favRes = await getWorkspaceDrawings(workspace.id, "favorites=true")
    expect(favRes.status).toBe(200)
    expect(favRes.headers.get("cache-control")).toBe("no-store")
    const favPage = (await favRes.json()) as DrawingsPage
    expect(favPage.total).toBe(2)
    expect(favPage.hasMore).toBe(false)
    expect(favPage.drawings.map((d) => d.id)).toEqual([d3.id, d1.id])
    expect(favPage.drawings.every((d) => d.favorite)).toBe(true)
    expect(favPage.drawings.every((d) => !("thumbnail" in d))).toBe(true)

    // Search escaping literal '%' (must match "Alpha 100%", NOT "Beta 1000")
    const pctRes = await getWorkspaceDrawings(
      workspace.id,
      `search=${encodeURIComponent("100%")}`,
    )
    expect(pctRes.status).toBe(200)
    const pctPage = (await pctRes.json()) as DrawingsPage
    expect(pctPage.total).toBe(1)
    expect(pctPage.drawings.map((d) => d.id)).toEqual([d1.id])

    // Search escaping literal '_' (must match "charlie flow_chart", NOT "Delta flowXchart")
    const underscoreRes = await getWorkspaceDrawings(
      workspace.id,
      `search=${encodeURIComponent("flow_chart")}`,
    )
    expect(underscoreRes.status).toBe(200)
    const underscorePage = (await underscoreRes.json()) as DrawingsPage
    expect(underscorePage.total).toBe(1)
    expect(underscorePage.drawings.map((d) => d.id)).toEqual([d3.id])

    // Search escaping literal '\'
    const slashRes = await getWorkspaceDrawings(
      workspace.id,
      `search=${encodeURIComponent("alpha\\sketch")}`,
    )
    expect(slashRes.status).toBe(200)
    const slashPage = (await slashRes.json()) as DrawingsPage
    expect(slashPage.total).toBe(1)
    expect(slashPage.drawings.map((d) => d.id)).toEqual([d5.id])

    // Sort by name (case-insensitive A-Z)
    const nameRes = await getWorkspaceDrawings(workspace.id, "sort=name")
    expect(nameRes.status).toBe(200)
    const namePage = (await nameRes.json()) as DrawingsPage
    expect(namePage.drawings.map((d) => d.title)).toEqual([
      "Alpha 100%",
      "Beta 1000",
      "charlie flow_chart",
      "Delta flowXchart",
      "Echo alpha\\sketch",
    ])

    // Clamping limit & offset safely via HTTP query params
    const clampedHigh = (await (
      await getWorkspaceDrawings(workspace.id, "limit=999&offset=-5")
    ).json()) as DrawingsPage
    expect(clampedHigh.limit).toBe(MAX_DRAWINGS_LIMIT)
    expect(clampedHigh.offset).toBe(0)

    const clampedLow = (await (
      await getWorkspaceDrawings(workspace.id, "limit=0&offset=notanumber")
    ).json()) as DrawingsPage
    expect(clampedLow.limit).toBe(1)
    expect(clampedLow.offset).toBe(0)
    expect(clampedLow.drawings).toHaveLength(1)
    expect(clampedLow.hasMore).toBe(true)

    // Huge offset caps safely without PostgreSQL bigint overflow
    const hugeOffsetRes = await getWorkspaceDrawings(
      workspace.id,
      "offset=99999999999999999999",
    )
    expect(hugeOffsetRes.status).toBe(200)
    const hugeOffsetPage = (await hugeOffsetRes.json()) as DrawingsPage
    expect(hugeOffsetPage.offset).toBe(MAX_DRAWINGS_OFFSET)
    expect(hugeOffsetPage.total).toBe(5)
    expect(hugeOffsetPage.drawings).toEqual([])
    expect(hugeOffsetPage.hasMore).toBe(false)

    const sciOffsetRes = await getWorkspaceDrawings(workspace.id, "offset=1e20")
    expect(sciOffsetRes.status).toBe(200)
    const sciOffsetPage = (await sciOffsetRes.json()) as DrawingsPage
    expect(sciOffsetPage.offset).toBe(MAX_DRAWINGS_OFFSET)
    expect(sciOffsetPage.drawings).toEqual([])

    // Float params truncate cleanly
    const floatRes = await getWorkspaceDrawings(
      workspace.id,
      "limit=2.9&offset=1.7",
    )
    expect(floatRes.status).toBe(200)
    const floatPage = (await floatRes.json()) as DrawingsPage
    expect(floatPage.limit).toBe(2)
    expect(floatPage.offset).toBe(1)
    expect(floatPage.drawings).toHaveLength(2)

    // Whitespace-only limit/offset fall back to defaults (24 / 0)
    const whitespaceRes = await getWorkspaceDrawings(
      workspace.id,
      "limit=%20%20&offset=%20",
    )
    expect(whitespaceRes.status).toBe(200)
    const whitespacePage = (await whitespaceRes.json()) as DrawingsPage
    expect(whitespacePage.limit).toBe(DEFAULT_DRAWINGS_LIMIT)
    expect(whitespacePage.offset).toBe(0)
    expect(whitespacePage.drawings).toHaveLength(5)

    // Outsider gets 404
    vi.mocked(getUser).mockResolvedValue(outsider)
    const outsiderRes = await getWorkspaceDrawings(workspace.id)
    expect(outsiderRes.status).toBe(404)
  })

  it("uses deterministic id tie-breakers when updated_at or title are identical", async () => {
    const owner = await createUser("TieBreakerOwner")
    const workspace = await createWorkspace(owner.id)
    const sameTime = new Date("2026-06-02T00:00:00.000Z")

    const a = await createDrawing({
      workspaceId: workspace.id,
      createdBy: owner.id,
      title: "Same Name",
      updatedAt: sameTime,
    })
    const b = await createDrawing({
      workspaceId: workspace.id,
      createdBy: owner.id,
      title: "Same Name",
      updatedAt: sameTime,
    })

    const expectedRecent = [a.id, b.id].sort((x, y) => y.localeCompare(x))
    const expectedName = [a.id, b.id].sort((x, y) => x.localeCompare(y))

    const recentPage = await getDrawings(workspace.id, owner.id, {
      sort: "recent",
    })
    expect(recentPage.drawings.map((d) => d.id)).toEqual(expectedRecent)

    const namePage = await getDrawings(workspace.id, owner.id, {
      sort: "name",
    })
    expect(namePage.drawings.map((d) => d.id)).toEqual(expectedName)
  })
})

describe("getDrawingThumbnail & GET /api/drawings/:id/thumbnail", () => {
  it("enforces auth, membership, UUID validation, PNG decoding, and versioned Cache-Control headers", async () => {
    const owner = await createUser("ThumbOwner")
    const viewer = await createUser("ThumbViewer")
    const outsider = await createUser("ThumbOutsider")
    const workspace = await createWorkspace(owner.id)
    await addMember(workspace.id, viewer.id, "viewer")

    const withThumb = await createDrawing({
      workspaceId: workspace.id,
      createdBy: owner.id,
      title: "Has Thumbnail",
      thumbnail: SAMPLE_PNG_DATA_URL,
      version: 4,
    })
    const withoutThumb = await createDrawing({
      workspaceId: workspace.id,
      createdBy: owner.id,
      title: "No Thumbnail",
      thumbnail: null,
      version: 1,
    })
    const malformedThumb = await createDrawing({
      workspaceId: workspace.id,
      createdBy: owner.id,
      title: "Malformed Thumbnail",
      thumbnail: "data:image/svg+xml;base64,PHN2Zy8+",
      version: 1,
    })
    const disguisedNonPngThumb = await createDrawing({
      workspaceId: workspace.id,
      createdBy: owner.id,
      title: "Disguised Non-PNG Thumbnail",
      thumbnail: `data:image/png;base64,${Buffer.from("<html>not a png</html>").toString("base64")}`,
      version: 1,
    })

    // Direct helper check
    expect(await getDrawingThumbnail(withThumb.id, owner.id)).toEqual({
      thumbnail: SAMPLE_PNG_DATA_URL,
      version: 4,
    })
    expect(await getDrawingThumbnail(withThumb.id, outsider.id)).toBeNull()

    // 401 unauthenticated
    const unauthRes = await getThumbnail(withThumb.id, "v=4")
    expect(unauthRes.status).toBe(401)
    expect(unauthRes.headers.get("cache-control")).toBe("no-store")

    // 404 for invalid UUID (cleanly without hitting Postgres)
    vi.mocked(getUser).mockResolvedValue(owner)
    const invalidIdRes = await getThumbnail("not-a-uuid")
    expect(invalidIdRes.status).toBe(404)

    // 404 for nonexistent drawing
    const missingRes = await getThumbnail(randomUUID())
    expect(missingRes.status).toBe(404)

    // 404 for outsider
    vi.mocked(getUser).mockResolvedValue(outsider)
    const outsiderRes = await getThumbnail(withThumb.id, "v=4")
    expect(outsiderRes.status).toBe(404)

    // 404 for null thumbnail
    vi.mocked(getUser).mockResolvedValue(owner)
    const nullRes = await getThumbnail(withoutThumb.id, "v=1")
    expect(nullRes.status).toBe(404)

    // 404 for malformed non-PNG thumbnail
    const malformedRes = await getThumbnail(malformedThumb.id, "v=1")
    expect(malformedRes.status).toBe(404)

    // 404 for non-PNG bytes disguised under data:image/png;base64, prefix
    const disguisedRes = await getThumbnail(disguisedNonPngThumb.id, "v=1")
    expect(disguisedRes.status).toBe(404)

    // 200 binary PNG with immutable cache when ?v matches current version (also works for viewer)
    vi.mocked(getUser).mockResolvedValue(viewer)
    const versionedRes = await getThumbnail(withThumb.id, "v=4")
    expect(versionedRes.status).toBe(200)
    expect(versionedRes.headers.get("content-type")).toBe("image/png")
    expect(versionedRes.headers.get("x-content-type-options")).toBe("nosniff")
    expect(versionedRes.headers.get("cache-control")).toBe(
      "private, max-age=31536000, immutable",
    )
    const body = Buffer.from(await versionedRes.arrayBuffer())
    expect(body.equals(SAMPLE_PNG_BYTES)).toBe(true)

    // 200 with private, no-cache when unversioned
    const unversionedRes = await getThumbnail(withThumb.id)
    expect(unversionedRes.status).toBe(200)
    expect(unversionedRes.headers.get("content-type")).toBe("image/png")
    expect(unversionedRes.headers.get("x-content-type-options")).toBe("nosniff")
    expect(unversionedRes.headers.get("cache-control")).toBe(
      "private, no-cache",
    )

    // 200 with private, no-cache when ?v mismatches current version
    const staleVersionRes = await getThumbnail(withThumb.id, "v=3")
    expect(staleVersionRes.status).toBe(200)
    expect(staleVersionRes.headers.get("cache-control")).toBe(
      "private, no-cache",
    )
  })
})
