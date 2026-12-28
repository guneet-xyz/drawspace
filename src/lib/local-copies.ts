import type { Scene } from "@/lib/types"
import { sceneSchema } from "@/lib/validation"

export type LocalDrawing = {
  scene: Scene
  title: string
  version: number
  /** Exactly as stored, to recognise it later. */
  raw: string
}
export type OlderCopy = LocalDrawing & { name: string }

function parseLocal(raw: string | null): LocalDrawing | null {
  try {
    if (!raw) return null
    const data = JSON.parse(raw)
    const parsed = sceneSchema.safeParse(data.scene)
    if (!parsed.success || typeof data.title !== "string") return null
    return {
      scene: parsed.data,
      title: data.title,
      version: Number(data.version) || 1,
      raw,
    }
  } catch {
    return null
  }
}

export function readLocal(key: string): LocalDrawing | null {
  try {
    return parseLocal(localStorage.getItem(key))
  } catch {
    return null
  }
}

/** Newest first. Older releases kept a single copy, without a time. */
function olderCopyNames(key: string) {
  return Object.keys(localStorage)
    .filter(
      (name) => name === `${key}:stale` || name.startsWith(`${key}:stale:`),
    )
    .sort()
    .reverse()
}

/**
 * Moves an unsaved draft that no longer fits the server's version out of the
 * way of new edits, here or in other tabs. Every copy gets its own name, so
 * that it never replaces another one, and dismissing it can't affect a newer
 * one. Returns the name it can be found under.
 */
export function setAsideDraft(key: string, draft?: string | null): string {
  try {
    const current = localStorage.getItem(key)
    const raw = draft ?? current
    if (raw === null) return key
    const names = olderCopyNames(key)
    let time = Date.now()
    while (names.includes(`${key}:stale:${time}`)) time += 1
    // First, because there may not be enough room for two.
    if (current === raw) localStorage.removeItem(key)
    // Another tab may have done this already.
    const known = names.find((name) => localStorage.getItem(name) === raw)
    if (known) return known
    const name = `${key}:stale:${time}`
    try {
      localStorage.setItem(name, raw)
      return name
    } catch {
      if (current === raw) localStorage.setItem(key, raw)
    }
  } catch {
    /* optional recovery storage */
  }
  return key
}

/** Copies that were neither dismissed nor recovered, newest first. */
export function readOlderCopies(key: string, version?: number): OlderCopy[] {
  try {
    return [key, ...olderCopyNames(key)].flatMap((name) => {
      const raw = localStorage.getItem(name)
      const copy = parseLocal(raw)
      // The draft itself only counts if it could not be set aside.
      if (!raw || !copy || (name === key && copy.version === version)) return []
      return [{ ...copy, name }]
    })
  } catch {
    return []
  }
}

/** Whether exactly this is stored, and not something that has replaced it. */
export function isStored(name: string, raw: string | null) {
  try {
    return raw !== null && localStorage.getItem(name) === raw
  } catch {
    return false
  }
}

/** Removes exactly this copy, not one that has replaced it since. */
export function dismissCopy({
  name,
  raw,
}: {
  name: string
  raw: string | null
}) {
  if (!isStored(name, raw)) return
  try {
    localStorage.removeItem(name)
  } catch {
    /* optional recovery storage */
  }
}
