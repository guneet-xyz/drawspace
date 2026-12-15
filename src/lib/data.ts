import "server-only"

import { hashToken } from "@/lib/crypto"
import { sql } from "@/lib/db"
import type {
  Drawing,
  DrawingDocument,
  DrawingsPage,
  DrawingsSort,
  Member,
  Role,
  User,
  Workspace,
} from "@/lib/types"

export const DEFAULT_DRAWINGS_LIMIT = 24
export const MAX_DRAWINGS_LIMIT = 100
export const MAX_DRAWINGS_OFFSET = 2_147_483_647

export type GetDrawingsOptions = {
  limit?: number
  offset?: number
  favorites?: boolean
  search?: string
  sort?: DrawingsSort
}

function escapeLikePattern(value: string) {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`)
}

export async function getWorkspaces(userId: string): Promise<Workspace[]> {
  const rows = await sql<Workspace[]>`
    SELECT w.id, w.name, m.role,
      (SELECT count(*)::int FROM memberships WHERE workspace_id = w.id) AS member_count
    FROM workspaces w JOIN memberships m ON m.workspace_id = w.id
    WHERE m.user_id = ${userId} ORDER BY w.created_at
  `
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    role: row.role,
    member_count: row.member_count,
  }))
}

type DrawingRow = Omit<Drawing, "updated_at"> & {
  updated_at: Date | string
}

export async function getDrawings(
  workspaceId: string,
  userId: string,
  options: GetDrawingsOptions = {},
): Promise<DrawingsPage> {
  const limit =
    typeof options.limit === "number" && Number.isFinite(options.limit)
      ? Math.min(MAX_DRAWINGS_LIMIT, Math.max(1, Math.trunc(options.limit)))
      : DEFAULT_DRAWINGS_LIMIT
  const offset =
    typeof options.offset === "number" && Number.isFinite(options.offset)
      ? Math.min(MAX_DRAWINGS_OFFSET, Math.max(0, Math.trunc(options.offset)))
      : 0
  const favorites = Boolean(options.favorites)
  const search = options.search?.trim() ?? ""
  const searchPattern = search ? `%${escapeLikePattern(search)}%` : null
  const sort: DrawingsSort = options.sort === "name" ? "name" : "recent"

  const countFavoritesJoin = favorites
    ? sql`JOIN favorites f ON f.drawing_id = d.id AND f.user_id = ${userId}`
    : sql``
  const rowsFavoritesJoin = favorites
    ? sql`JOIN favorites f ON f.drawing_id = d.id AND f.user_id = ${userId}`
    : sql`LEFT JOIN favorites f ON f.drawing_id = d.id AND f.user_id = ${userId}`
  const searchFilter = searchPattern
    ? sql`AND d.title ILIKE ${searchPattern} ESCAPE '\\'`
    : sql``
  const orderBy =
    sort === "name"
      ? sql`ORDER BY lower(d.title) ASC, d.title ASC, d.id ASC`
      : sql`ORDER BY d.updated_at DESC, d.id DESC`

  const [[countRow], rows] = await Promise.all([
    sql<{ total: number }[]>`
      SELECT count(*)::int AS total
      FROM drawings d
      JOIN memberships m ON m.workspace_id = d.workspace_id AND m.user_id = ${userId}
      ${countFavoritesJoin}
      WHERE d.workspace_id = ${workspaceId}
        ${searchFilter}
    `,
    sql<DrawingRow[]>`
      SELECT d.id, d.workspace_id, d.title,
        (d.thumbnail IS NOT NULL) AS has_thumbnail,
        d.version, d.updated_at,
        u.name AS creator_name, (f.user_id IS NOT NULL) AS favorite
      FROM drawings d
      JOIN memberships m ON m.workspace_id = d.workspace_id AND m.user_id = ${userId}
      LEFT JOIN users u ON u.id = d.created_by
      ${rowsFavoritesJoin}
      WHERE d.workspace_id = ${workspaceId}
        ${searchFilter}
      ${orderBy}
      LIMIT ${limit} OFFSET ${offset}
    `,
  ])

  const drawings: Drawing[] = rows.map((row) => ({
    id: row.id,
    workspace_id: row.workspace_id,
    title: row.title,
    has_thumbnail: Boolean(row.has_thumbnail),
    version: row.version,
    updated_at:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at),
    creator_name: row.creator_name,
    favorite: Boolean(row.favorite),
  }))
  const total = countRow?.total ?? 0
  return {
    drawings,
    total,
    limit,
    offset,
    hasMore: offset + drawings.length < total,
  }
}

export async function getDrawingThumbnail(
  id: string,
  userId: string,
): Promise<{ thumbnail: string | null; version: number } | null> {
  const [row] = await sql<{ thumbnail: string | null; version: number }[]>`
    SELECT d.thumbnail, d.version
    FROM drawings d
    JOIN memberships m ON m.workspace_id = d.workspace_id AND m.user_id = ${userId}
    WHERE d.id = ${id}
  `
  return row ?? null
}

export async function getDrawing(id: string, userId: string) {
  const [drawing] = await sql<DrawingDocument[]>`
    SELECT d.*, m.role, w.name AS workspace_name, u.name AS creator_name,
      (f.user_id IS NOT NULL) AS favorite
    FROM drawings d JOIN memberships m ON m.workspace_id = d.workspace_id AND m.user_id = ${userId}
    JOIN workspaces w ON w.id = d.workspace_id LEFT JOIN users u ON u.id = d.created_by
    LEFT JOIN favorites f ON f.drawing_id = d.id AND f.user_id = ${userId}
    WHERE d.id = ${id}
  `
  return drawing ?? null
}

export async function getDrawingRole(
  id: string,
  userId: string,
): Promise<Role | null> {
  const [row] = await sql<{ role: Role }[]>`
    SELECT m.role
    FROM drawings d JOIN memberships m ON m.workspace_id = d.workspace_id AND m.user_id = ${userId}
    WHERE d.id = ${id}
  `
  return row?.role ?? null
}

export async function getMembers(workspaceId: string) {
  return sql<Member[]>`
    SELECT u.id, u.name, u.email, m.role, m.created_at
    FROM memberships m JOIN users u ON u.id = m.user_id
    WHERE m.workspace_id = ${workspaceId} ORDER BY m.created_at
  `
}

export async function getSharedDrawing(value: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) return null
  const [drawing] = await sql<
    (Pick<DrawingDocument, "id" | "title" | "scene" | "version"> & {
      owner_name: string
    })[]
  >`
    SELECT d.id, d.title, d.scene, d.version, u.name AS owner_name
    FROM shares s JOIN drawings d ON d.id = s.drawing_id LEFT JOIN users u ON u.id = d.created_by
    WHERE s.token_hash = ${hashToken(value)} AND (s.expires_at IS NULL OR s.expires_at > now())
  `
  return drawing ?? null
}

export function publicUser(user: User) {
  return { id: user.id, name: user.name, email: user.email }
}
