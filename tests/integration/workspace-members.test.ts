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

import { POST as apiPost } from "../../src/app/api/[...path]/route"
import { getUser } from "../../src/lib/auth"
import { hashPassword, token } from "../../src/lib/crypto"
import { sql } from "../../src/lib/db"

vi.mock("server-only", () => ({}))
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set() {}, delete() {} }),
}))
vi.mock("@/lib/auth", () => ({
  getUser: vi.fn(async () => null),
  createSession: vi.fn(),
  SESSION_COOKIE: "drawspace_session",
}))

const origin = "http://localhost:3315"
const prefix = `workspace-members-test-${token().slice(0, 10).toLowerCase()}`
const MEMBER_ADD_LIMIT = 10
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

async function createWorkspace(ownerId: string, name = "Test Workspace") {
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

function postMembers(workspaceId: string, data: unknown) {
  const path = `workspaces/${workspaceId}/members`
  return apiPost(
    new NextRequest(`${origin}/api/${path}`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(data),
    }),
    { params: Promise.resolve({ path: path.split("/") }) },
  )
}

beforeEach(() => {
  vi.stubEnv("APP_URL", origin)
  vi.mocked(getUser).mockReset().mockResolvedValue(null)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

afterAll(async () => {
  if (createdUserIds.length > 0) {
    const keys = createdUserIds.map((id) => `members:${id}`)
    await sql`DELETE FROM rate_limits WHERE key IN ${sql(keys)}`
  }
  if (createdWorkspaceIds.length > 0) {
    await sql`DELETE FROM workspaces WHERE id IN ${sql(createdWorkspaceIds)}`
  }
  if (createdUserIds.length > 0) {
    await sql`DELETE FROM users WHERE id IN ${sql(createdUserIds)}`
  }
  await sql.end()
})

describe("POST /api/workspaces/:id/members", () => {
  it("adds a registered user and returns the updated members list", async () => {
    const owner = await createUser("Workspace Owner")
    const invitee = await createUser("New Member")
    const workspace = await createWorkspace(owner.id)

    vi.mocked(getUser).mockResolvedValue(owner)

    const response = await postMembers(workspace.id, {
      email: invitee.email,
      role: "editor",
    })
    expect(response.status).toBe(201)

    const members = (await response.json()) as Array<{
      id: string
      name: string
      email: string
      role: string
    }>
    expect(members).toHaveLength(2)
    expect(members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: owner.id,
          name: owner.name,
          email: owner.email,
          role: "owner",
        }),
        expect.objectContaining({
          id: invitee.id,
          name: invitee.name,
          email: invitee.email,
          role: "editor",
        }),
      ]),
    )
  })

  it("rate-limits repeated probes per user and blocks enumeration of registered emails while throttled", async () => {
    const owner = await createUser("Probing Owner")
    const registered = await createUser("Registered Target")
    const workspace = await createWorkspace(owner.id)

    vi.mocked(getUser).mockResolvedValue(owner)

    for (let i = 0; i < MEMBER_ADD_LIMIT; i++) {
      const probe = await postMembers(workspace.id, {
        email: address("nonexistent"),
        role: "viewer",
      })
      expect(probe.status).toBe(400)
    }

    const throttledUnknown = await postMembers(workspace.id, {
      email: address("nonexistent"),
      role: "viewer",
    })
    expect(throttledUnknown.status).toBe(429)
    expect(await throttledUnknown.json()).toEqual({
      error: "Too many attempts. Please try again later.",
    })

    const throttledRegistered = await postMembers(workspace.id, {
      email: registered.email,
      role: "viewer",
    })
    expect(throttledRegistered.status).toBe(429)
    expect(await throttledRegistered.json()).toEqual({
      error: "Too many attempts. Please try again later.",
    })

    const memberships = await sql<{ user_id: string }[]>`
      SELECT user_id FROM memberships
      WHERE workspace_id = ${workspace.id} AND user_id = ${registered.id}
    `
    expect(memberships).toHaveLength(0)

    const rateLimitRows = await sql<{ key: string }[]>`
      SELECT key FROM rate_limits WHERE key = ${`members:${owner.id}`}
    `
    expect(rateLimitRows.map((row) => row.key)).toEqual([`members:${owner.id}`])
  })

  it("isolates rate-limit buckets per authenticated user", async () => {
    const throttledOwner = await createUser("Throttled Owner")
    const otherOwner = await createUser("Other Owner")
    const invitee = await createUser("Invited Member")
    const throttledWorkspace = await createWorkspace(throttledOwner.id)
    const otherWorkspace = await createWorkspace(otherOwner.id)

    vi.mocked(getUser).mockResolvedValue(throttledOwner)
    for (let i = 0; i < MEMBER_ADD_LIMIT; i++) {
      const probe = await postMembers(throttledWorkspace.id, {
        email: address("probe"),
        role: "viewer",
      })
      expect(probe.status).toBe(400)
    }
    expect(
      (
        await postMembers(throttledWorkspace.id, {
          email: invitee.email,
          role: "viewer",
        })
      ).status,
    ).toBe(429)

    vi.mocked(getUser).mockResolvedValue(otherOwner)
    const otherResponse = await postMembers(otherWorkspace.id, {
      email: invitee.email,
      role: "viewer",
    })
    expect(otherResponse.status).toBe(201)
    const otherMembers = (await otherResponse.json()) as Array<{
      id: string
      role: string
    }>
    expect(otherMembers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: invitee.id, role: "viewer" }),
      ]),
    )

    vi.mocked(getUser).mockResolvedValue(throttledOwner)
    expect(
      (
        await postMembers(throttledWorkspace.id, {
          email: invitee.email,
          role: "viewer",
        })
      ).status,
    ).toBe(429)
  })
})
