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

import {
  PATCH as apiPatch,
  POST as apiPost,
} from "../../src/app/api/[...path]/route"
import { getUser } from "../../src/lib/auth"
import { hashPassword, token } from "../../src/lib/crypto"
import { getDrawings } from "../../src/lib/data"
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

const origin = "http://localhost:3319"
const prefix = `drawing-preview-test-${token().slice(0, 10).toLowerCase()}`
const NEW_PREVIEW = "data:image/png;base64,bmV3"
const OLD_PREVIEW = "data:image/png;base64,b2xk"
const EDITED_AT = new Date("2026-06-01T12:00:00.000Z")

const createdUserIds: string[] = []
const createdWorkspaceIds: string[] = []

async function createUser(name: string) {
  const [user] = await sql<{ id: string; name: string; email: string }[]>`
    INSERT INTO users (name, email, password_hash)
    VALUES (${name}, ${`${prefix}-${createdUserIds.length}@example.com`}, ${await hashPassword("test-password-only")})
    RETURNING id, name, email
  `
  createdUserIds.push(user.id)
  return user
}

async function createWorkspace(ownerId: string) {
  const [workspace] = await sql<{ id: string }[]>`
    INSERT INTO workspaces (name) VALUES ('Previews') RETURNING id
  `
  createdWorkspaceIds.push(workspace.id)
  await addMember(workspace.id, ownerId, "owner")
  return workspace.id
}

async function addMember(workspaceId: string, userId: string, role: Role) {
  await sql`
    INSERT INTO memberships (workspace_id, user_id, role)
    VALUES (${workspaceId}, ${userId}, ${role})
  `
}

async function createDrawing(
  workspaceId: string,
  options: { thumbnail?: string; version?: number; updatedAt?: Date } = {},
) {
  const [drawing] = await sql<{ id: string }[]>`
    INSERT INTO drawings (workspace_id, title, scene, thumbnail, version, updated_at)
    VALUES (
      ${workspaceId}, 'Sketch',
      ${sql.json({ elements: [{ id: "el-1", type: "rectangle" }], appState: {}, files: {} })},
      ${options.thumbnail ?? null}, ${options.version ?? 1},
      ${options.updatedAt ?? EDITED_AT}
    ) RETURNING id
  `
  return drawing.id
}

async function stored(id: string) {
  const [drawing] = await sql`SELECT * FROM drawings WHERE id = ${id}`
  return drawing
}

function send(
  method: "POST" | "PATCH",
  path: string,
  data: unknown,
  headers: Record<string, string> = {},
) {
  return (method === "POST" ? apiPost : apiPatch)(
    new NextRequest(`${origin}/api/${path}`, {
      method,
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        ...headers,
      },
      body: JSON.stringify(data),
    }),
    { params: Promise.resolve({ path: path.split("/") }) },
  )
}
const sendPreview = (
  id: string,
  data: unknown = { version: 1, thumbnail: NEW_PREVIEW },
  headers?: Record<string, string>,
) => send("POST", `drawings/${id}/preview`, data, headers)

beforeEach(() => {
  vi.stubEnv("APP_URL", origin)
  vi.mocked(getUser).mockReset().mockResolvedValue(null)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

afterAll(async () => {
  if (createdWorkspaceIds.length > 0)
    await sql`DELETE FROM workspaces WHERE id IN ${sql(createdWorkspaceIds)}`
  if (createdUserIds.length > 0)
    await sql`DELETE FROM users WHERE id IN ${sql(createdUserIds)}`
  await sql.end()
})

describe("POST /api/drawings/:id/preview", () => {
  it("adds a missing preview for everyone who can edit and changes nothing else", async () => {
    const owner = await createUser("Owner")
    const workspaceId = await createWorkspace(owner.id)
    for (const role of ["owner", "admin", "editor"] as const) {
      const member = role === "owner" ? owner : await createUser(role)
      if (role !== "owner") await addMember(workspaceId, member.id, role)
      vi.mocked(getUser).mockResolvedValue(member)
      const id = await createDrawing(workspaceId)
      const newer = await createDrawing(workspaceId, {
        updatedAt: new Date(EDITED_AT.getTime() + 1000),
      })
      const before = await stored(id)
      const response = await sendPreview(id, {
        version: 1,
        thumbnail: NEW_PREVIEW,
        title: "Ignored",
        scene: { elements: [], appState: {}, files: {} },
      })
      expect(response.status, role).toBe(200)
      expect(await response.json()).toEqual({ saved: true })
      expect(await stored(id)).toEqual({ ...before, thumbnail: NEW_PREVIEW })
      const { drawings } = await getDrawings(workspaceId, member.id)
      const order = drawings.map((drawing) => drawing.id)
      expect(order.indexOf(newer)).toBeLessThan(order.indexOf(id))
    }
  })

  it("never replaces a preview or stores one of another version", async () => {
    const owner = await createUser("Owner")
    vi.mocked(getUser).mockResolvedValue(owner)
    const workspaceId = await createWorkspace(owner.id)
    for (const [options, version] of [
      [{ thumbnail: OLD_PREVIEW }, 1],
      [{ version: 3 }, 2],
      [{ version: 3 }, 4],
    ] as const) {
      const id = await createDrawing(workspaceId, options)
      const before = await stored(id)
      const response = await sendPreview(id, {
        version,
        thumbnail: NEW_PREVIEW,
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ saved: false })
      expect(await stored(id)).toEqual(before)
    }
  })

  it("always keeps the preview of an edit saved at the same time", async () => {
    const owner = await createUser("Owner")
    vi.mocked(getUser).mockResolvedValue(owner)
    const workspaceId = await createWorkspace(owner.id)
    for (let round = 0; round < 10; round += 1) {
      const id = await createDrawing(workspaceId)
      const requests = [
        () => sendPreview(id, { version: 1, thumbnail: OLD_PREVIEW }),
        () =>
          send("PATCH", `drawings/${id}`, {
            version: 1,
            title: "Edited",
            thumbnail: NEW_PREVIEW,
          }),
      ]
      if (round % 2) requests.reverse()
      const responses = await Promise.all(requests.map((request) => request()))
      expect(responses.map((response) => response.status)).toEqual([200, 200])
      expect(await stored(id)).toMatchObject({
        title: "Edited",
        version: 2,
        thumbnail: NEW_PREVIEW,
      })
    }
  })

  it("rejects everyone who can't edit, other origins and invalid previews", async () => {
    const owner = await createUser("Owner")
    const viewer = await createUser("Viewer")
    const outsider = await createUser("Outsider")
    const workspaceId = await createWorkspace(owner.id)
    await addMember(workspaceId, viewer.id, "viewer")
    const id = await createDrawing(workspaceId)
    const before = await stored(id)

    expect((await sendPreview(id)).status).toBe(401)
    vi.mocked(getUser).mockResolvedValue(viewer)
    expect((await sendPreview(id)).status).toBe(403)
    vi.mocked(getUser).mockResolvedValue(outsider)
    expect((await sendPreview(id)).status).toBe(404)

    vi.mocked(getUser).mockResolvedValue(owner)
    expect((await sendPreview(randomUUID())).status).toBe(404)
    expect(
      (await sendPreview(id, undefined, { Origin: "https://evil.example" }))
        .status,
    ).toBe(403)
    expect(
      (await sendPreview(id, undefined, { "Content-Type": "text/plain" }))
        .status,
    ).toBe(415)
    expect(
      (
        await sendPreview(id, undefined, {
          "Content-Length": String(16 * 1024 * 1024 + 1),
        })
      ).status,
    ).toBe(413)
    for (const data of [
      { thumbnail: NEW_PREVIEW },
      { version: 1 },
      { version: 1, thumbnail: null },
      { version: 1, thumbnail: "https://example.com/a.png" },
      {
        version: 1,
        thumbnail: `data:image/png;base64,${"A".repeat(300000)}`,
      },
    ])
      expect((await sendPreview(id, data)).status).toBe(400)
    expect(await stored(id)).toEqual(before)
  })
})
