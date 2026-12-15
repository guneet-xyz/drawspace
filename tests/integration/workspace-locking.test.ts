import { NextRequest } from "next/server"
import type { TransactionSql } from "postgres"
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
  DELETE as apiDelete,
  PATCH as apiPatch,
  POST as apiPost,
} from "../../src/app/api/[...path]/route"
import { getUser } from "../../src/lib/auth"
import { hashPassword, token } from "../../src/lib/crypto"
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

const origin = "http://localhost:3316"
const prefix = `workspace-locking-test-${token().slice(0, 10).toLowerCase()}`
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

async function createWorkspace(ownerId: string, name = "Locking Workspace") {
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
  title = "Initial Drawing",
) {
  const [drawing] = await sql<{ id: string; title: string; version: number }[]>`
    INSERT INTO drawings (workspace_id, created_by, title)
    VALUES (${workspaceId}, ${createdBy}, ${title})
    RETURNING id, title, version
  `
  return drawing
}

function postDrawing(data: unknown) {
  const path = "drawings"
  return apiPost(
    new NextRequest(`${origin}/api/${path}`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(data),
    }),
    { params: Promise.resolve({ path: [path] }) },
  )
}

function patchDrawing(drawingId: string, data: unknown) {
  const path = `drawings/${drawingId}`
  return apiPatch(
    new NextRequest(`${origin}/api/${path}`, {
      method: "PATCH",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(data),
    }),
    { params: Promise.resolve({ path: path.split("/") }) },
  )
}

function deleteMember(workspaceId: string, memberId: string) {
  const path = `workspaces/${workspaceId}/members/${memberId}`
  return apiDelete(
    new NextRequest(`${origin}/api/${path}`, {
      method: "DELETE",
      headers: { origin },
    }),
    { params: Promise.resolve({ path: path.split("/") }) },
  )
}

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

type WorkspaceLockHandle = {
  pid: number
  isOpen: () => boolean
  release: () => Promise<void>
}

async function openWorkspaceLock(
  workspaceId: string,
  mode: "share" | "update",
  work?: (tx: TransactionSql) => Promise<void>,
): Promise<WorkspaceLockHandle> {
  let resolveReady!: (pid: number) => void
  let rejectReady!: (error: unknown) => void
  const ready = new Promise<number>((resolve, reject) => {
    resolveReady = resolve
    rejectReady = reject
  })

  let releaseTx!: () => void
  const waitForRelease = new Promise<void>((resolve) => {
    releaseTx = resolve
  })

  let open = true
  const txPromise = sql
    .begin(async (tx) => {
      const [{ pid }] = await tx<{ pid: number }[]>`
        SELECT pg_backend_pid() AS pid
      `
      if (mode === "share") {
        await tx`SELECT id FROM workspaces WHERE id = ${workspaceId} FOR SHARE`
      } else {
        await tx`SELECT id FROM workspaces WHERE id = ${workspaceId} FOR UPDATE`
      }
      if (work) await work(tx)
      resolveReady(pid)
      await waitForRelease
    })
    .finally(() => {
      open = false
    })

  txPromise.catch((error) => {
    rejectReady(error)
  })

  const pid = await ready

  return {
    pid,
    isOpen: () => open,
    release: async () => {
      releaseTx()
      await txPromise
    },
  }
}

async function waitForBlockedBackend(holderPid: number, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const blocked = await sql<{ pid: number }[]>`
      SELECT pid
      FROM pg_stat_activity
      WHERE ${holderPid} = ANY(pg_blocking_pids(pid))
    `
    if (blocked.length > 0) return
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  throw new Error(
    `Timed out waiting for a concurrent query to block on backend PID ${holderPid}`,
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
  if (createdWorkspaceIds.length > 0) {
    await sql`DELETE FROM workspaces WHERE id IN ${sql(createdWorkspaceIds)}`
  }
  if (createdUserIds.length > 0) {
    await sql`DELETE FROM users WHERE id IN ${sql(createdUserIds)}`
  }
  await sql.end()
})

describe("workspace row locking", () => {
  it("does not block PATCH /api/drawings/:id or POST /api/drawings while FOR SHARE is held on the workspace", async () => {
    const owner = await createUser("Owner")
    const editor = await createUser("Editor")
    const workspace = await createWorkspace(owner.id)
    await addMember(workspace.id, editor.id, "editor")
    const drawing = await createDrawing(workspace.id, editor.id, "Original")

    vi.mocked(getUser).mockResolvedValue(editor)

    const lock = await openWorkspaceLock(workspace.id, "share")
    let createdDrawingId: string | undefined
    try {
      const patchResponse = await withTimeout(
        patchDrawing(drawing.id, {
          version: drawing.version,
          title: "Updated Concurrently",
        }),
        2000,
        "PATCH /api/drawings/:id blocked while FOR SHARE was held",
      )
      expect(patchResponse.status).toBe(200)
      expect(lock.isOpen()).toBe(true)

      const postResponse = await withTimeout(
        postDrawing({
          workspaceId: workspace.id,
          title: "Created Concurrently",
        }),
        2000,
        "POST /api/drawings blocked while FOR SHARE was held",
      )
      expect(postResponse.status).toBe(201)
      expect(lock.isOpen()).toBe(true)
      const created = (await postResponse.json()) as { id: string }
      createdDrawingId = created.id
    } finally {
      await lock.release()
    }

    const [updated] = await sql<{ title: string; version: number }[]>`
      SELECT title, version FROM drawings WHERE id = ${drawing.id}
    `
    expect(updated).toEqual({ title: "Updated Concurrently", version: 2 })

    const [created] = await sql<{ title: string }[]>`
      SELECT title FROM drawings WHERE id = ${createdDrawingId!}
    `
    expect(created).toEqual({ title: "Created Concurrently" })
  })

  it("blocks PATCH /api/drawings/:id during FOR UPDATE membership revocation and rejects with 404 after commit", async () => {
    const owner = await createUser("Owner")
    const editor = await createUser("Revoked Editor")
    const workspace = await createWorkspace(owner.id)
    await addMember(workspace.id, editor.id, "editor")
    const drawing = await createDrawing(
      workspace.id,
      editor.id,
      "Before Revocation",
    )

    vi.mocked(getUser).mockResolvedValue(editor)

    const lock = await openWorkspaceLock(workspace.id, "update", async (tx) => {
      await tx`
        DELETE FROM memberships
        WHERE workspace_id = ${workspace.id} AND user_id = ${editor.id}
      `
    })

    let settled = false
    let requestPromise: Promise<Response> | undefined
    try {
      requestPromise = patchDrawing(drawing.id, {
        version: drawing.version,
        title: "Should Not Save",
      }).then((res) => {
        settled = true
        return res
      })

      await waitForBlockedBackend(lock.pid)
      expect(settled).toBe(false)

      await lock.release()

      const response = await withTimeout(
        requestPromise,
        2000,
        "PATCH /api/drawings/:id did not complete after FOR UPDATE committed",
      )
      expect(response.status).toBe(404)
    } finally {
      await lock.release()
      if (requestPromise) await requestPromise.catch(() => {})
    }

    const [unchanged] = await sql<{ title: string; version: number }[]>`
      SELECT title, version FROM drawings WHERE id = ${drawing.id}
    `
    expect(unchanged).toEqual({ title: "Before Revocation", version: 1 })
  })

  it("blocks PATCH /api/drawings/:id during FOR UPDATE role demotion and rejects with 403 after commit", async () => {
    const owner = await createUser("Owner")
    const editor = await createUser("Demoted Editor")
    const workspace = await createWorkspace(owner.id)
    await addMember(workspace.id, editor.id, "editor")
    const drawing = await createDrawing(
      workspace.id,
      editor.id,
      "Before Demotion",
    )

    vi.mocked(getUser).mockResolvedValue(editor)

    const lock = await openWorkspaceLock(workspace.id, "update", async (tx) => {
      await tx`
        UPDATE memberships
        SET role = 'viewer'
        WHERE workspace_id = ${workspace.id} AND user_id = ${editor.id}
      `
    })

    let settled = false
    let requestPromise: Promise<Response> | undefined
    try {
      requestPromise = patchDrawing(drawing.id, {
        version: drawing.version,
        title: "Viewer Cannot Save",
      }).then((res) => {
        settled = true
        return res
      })

      await waitForBlockedBackend(lock.pid)
      expect(settled).toBe(false)

      await lock.release()

      const response = await withTimeout(
        requestPromise,
        2000,
        "PATCH /api/drawings/:id did not complete after FOR UPDATE committed",
      )
      expect(response.status).toBe(403)
    } finally {
      await lock.release()
      if (requestPromise) await requestPromise.catch(() => {})
    }

    const [unchanged] = await sql<{ title: string; version: number }[]>`
      SELECT title, version FROM drawings WHERE id = ${drawing.id}
    `
    expect(unchanged).toEqual({ title: "Before Demotion", version: 1 })
  })

  it("blocks DELETE /api/workspaces/:id/members/:memberId while FOR SHARE is held until commit", async () => {
    const owner = await createUser("Owner")
    const editor = await createUser("Member To Remove")
    const workspace = await createWorkspace(owner.id)
    await addMember(workspace.id, editor.id, "editor")

    vi.mocked(getUser).mockResolvedValue(owner)

    const lock = await openWorkspaceLock(workspace.id, "share")

    let settled = false
    let requestPromise: Promise<Response> | undefined
    try {
      requestPromise = deleteMember(workspace.id, editor.id).then((res) => {
        settled = true
        return res
      })

      await waitForBlockedBackend(lock.pid)
      expect(settled).toBe(false)

      await lock.release()

      const response = await withTimeout(
        requestPromise,
        2000,
        "DELETE /api/workspaces/:id/members/:memberId did not complete after FOR SHARE committed",
      )
      expect(response.status).toBe(200)
    } finally {
      await lock.release()
      if (requestPromise) await requestPromise.catch(() => {})
    }

    const remaining = await sql<{ user_id: string }[]>`
      SELECT user_id FROM memberships
      WHERE workspace_id = ${workspace.id} AND user_id = ${editor.id}
    `
    expect(remaining).toHaveLength(0)
  })
})
