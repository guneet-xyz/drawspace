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
import { getUser } from "../../src/lib/auth"
import { hashPassword, hashToken, token } from "../../src/lib/crypto"
import { getDrawing, getDrawingRole } from "../../src/lib/data"
import { sql } from "../../src/lib/db"
import type { Role } from "../../src/lib/types"

vi.mock("server-only", () => ({}))
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set() {}, delete() {} }),
}))
vi.mock("@/lib/auth", () => ({
  getUser: vi.fn(async () => null),
  createSession: vi.fn(),
  SESSION_COOKIE: "drawspace_session",
}))
vi.mock("@/lib/data", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/data")>()
  return {
    ...actual,
    getDrawing: vi.fn(actual.getDrawing),
    getDrawingRole: vi.fn(actual.getDrawingRole),
  }
})

const origin = "http://localhost:3317"
const prefix = `drawing-shares-test-${token().slice(0, 10).toLowerCase()}`
let sequence = 0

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

async function createWorkspace(ownerId: string, name = "Shares Workspace") {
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

async function createDrawing(
  workspaceId: string,
  createdBy: string,
  title = "Shared Drawing",
) {
  const [drawing] = await sql<{ id: string }[]>`
    INSERT INTO drawings (workspace_id, created_by, title, scene, thumbnail)
    VALUES (
      ${workspaceId},
      ${createdBy},
      ${title},
      ${sql.json({ elements: [{ id: "el-1", type: "rectangle" }], appState: {}, files: {} })},
      ${"data:image/svg+xml;base64,PHN2Zy8+"}
    )
    RETURNING id
  `
  return drawing
}

async function createShare(
  drawingId: string,
  createdBy: string,
  expiresAt: Date | null,
) {
  const [share] = await sql<
    { id: string; created_at: Date; expires_at: Date | null }[]
  >`
    INSERT INTO shares (drawing_id, token_hash, created_by, expires_at)
    VALUES (${drawingId}, ${hashToken(token())}, ${createdBy}, ${expiresAt})
    RETURNING id, created_at, expires_at
  `
  return share
}

function getShares(drawingId: string) {
  const path = `drawings/${drawingId}/shares`
  return apiGet(
    new NextRequest(`${origin}/api/${path}`, {
      method: "GET",
    }),
    { params: Promise.resolve({ path: path.split("/") }) },
  )
}

beforeEach(() => {
  vi.stubEnv("APP_URL", origin)
  vi.mocked(getUser).mockReset().mockResolvedValue(null)
  vi.mocked(getDrawing).mockClear()
  vi.mocked(getDrawingRole).mockClear()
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

describe("getDrawingRole", () => {
  it("returns each member's workspace role and null for non-members or nonexistent drawings", async () => {
    const owner = await createUser("Owner")
    const admin = await createUser("Admin")
    const editor = await createUser("Editor")
    const viewer = await createUser("Viewer")
    const outsider = await createUser("Outsider")

    const workspace = await createWorkspace(owner.id)
    await addMember(workspace.id, admin.id, "admin")
    await addMember(workspace.id, editor.id, "editor")
    await addMember(workspace.id, viewer.id, "viewer")

    const drawing = await createDrawing(workspace.id, owner.id)

    expect(await getDrawingRole(drawing.id, owner.id)).toBe("owner")
    expect(await getDrawingRole(drawing.id, admin.id)).toBe("admin")
    expect(await getDrawingRole(drawing.id, editor.id)).toBe("editor")
    expect(await getDrawingRole(drawing.id, viewer.id)).toBe("viewer")
    expect(await getDrawingRole(drawing.id, outsider.id)).toBeNull()
    expect(await getDrawingRole(randomUUID(), owner.id)).toBeNull()
  })
})

describe("GET /api/drawings/:id/shares", () => {
  it("returns 200 with active shares for owner, admin, and editor without calling getDrawing", async () => {
    const owner = await createUser("Owner")
    const admin = await createUser("Admin")
    const editor = await createUser("Editor")

    const workspace = await createWorkspace(owner.id)
    await addMember(workspace.id, admin.id, "admin")
    await addMember(workspace.id, editor.id, "editor")

    const drawing = await createDrawing(workspace.id, owner.id)
    const permanentShare = await createShare(drawing.id, owner.id, null)
    const futureShare = await createShare(
      drawing.id,
      admin.id,
      new Date(Date.now() + 7 * 86400000),
    )
    const expiredShare = await createShare(
      drawing.id,
      owner.id,
      new Date(Date.now() - 60000),
    )

    for (const actor of [owner, admin, editor]) {
      vi.mocked(getUser).mockResolvedValue(actor)
      vi.mocked(getDrawing).mockClear()
      vi.mocked(getDrawingRole).mockClear()

      const response = await getShares(drawing.id)
      expect(response.status).toBe(200)

      const shares = (await response.json()) as Array<{
        id: string
        created_at: string
        expires_at: string | null
      }>
      const returnedIds = shares.map((share) => share.id)
      expect(returnedIds).toHaveLength(2)
      expect(returnedIds).toEqual(
        expect.arrayContaining([permanentShare.id, futureShare.id]),
      )
      expect(returnedIds).not.toContain(expiredShare.id)

      expect(getDrawingRole).toHaveBeenCalledTimes(1)
      expect(getDrawingRole).toHaveBeenCalledWith(drawing.id, actor.id)
      expect(getDrawing).not.toHaveBeenCalled()
    }
  })

  it("returns 403 for a viewer without calling getDrawing", async () => {
    const owner = await createUser("Owner")
    const viewer = await createUser("Viewer")
    const workspace = await createWorkspace(owner.id)
    await addMember(workspace.id, viewer.id, "viewer")
    const drawing = await createDrawing(workspace.id, owner.id)

    vi.mocked(getUser).mockResolvedValue(viewer)

    const response = await getShares(drawing.id)
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({
      error: "You do not have permission to do this.",
    })
    expect(getDrawingRole).toHaveBeenCalledWith(drawing.id, viewer.id)
    expect(getDrawing).not.toHaveBeenCalled()
  })

  it("returns 404 for an outsider or a nonexistent drawing without calling getDrawing", async () => {
    const owner = await createUser("Owner")
    const outsider = await createUser("Outsider")
    const workspace = await createWorkspace(owner.id)
    const drawing = await createDrawing(workspace.id, owner.id)

    vi.mocked(getUser).mockResolvedValue(outsider)
    const outsiderResponse = await getShares(drawing.id)
    expect(outsiderResponse.status).toBe(404)
    expect(await outsiderResponse.json()).toEqual({
      error: "This resource was not found, or you do not have access.",
    })

    vi.mocked(getUser).mockResolvedValue(owner)
    const missingId = randomUUID()
    const missingResponse = await getShares(missingId)
    expect(missingResponse.status).toBe(404)
    expect(await missingResponse.json()).toEqual({
      error: "This resource was not found, or you do not have access.",
    })

    expect(getDrawing).not.toHaveBeenCalled()
  })

  it("returns 401 when unauthenticated without calling getDrawing or getDrawingRole", async () => {
    const response = await getShares(randomUUID())
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({
      error: "Please sign in to continue.",
    })
    expect(getDrawingRole).not.toHaveBeenCalled()
    expect(getDrawing).not.toHaveBeenCalled()
  })
})
