import type { Scene } from "@/lib/types"
import { sceneSchema } from "@/lib/validation"

/** `raw` is exactly what is stored, to tell it from what may replace it. */
export type LocalDrawing = {
  scene: Scene
  title: string
  version: number
  raw: string
}
type StoredCopy = { name: string; raw: string }
type MaybeStored = { name: string; raw: string | null }
export type OlderCopy = LocalDrawing & StoredCopy

/** How many set aside copies a drawing can have. */
export const MAX_COPIES = 3
/** In characters. The browsers we support all allow this much per site. */
const STORAGE_LIMIT = 5 * 1024 * 1024
/** Older releases kept a single copy, without a time. */
const COPY_NAME = /^(drawspace:recovery:[^:]+):stale(?::(\d{1,15})(?::\w*)?)?$/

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

/** The set aside copies of one drawing, or of all of them. Newest first. */
function listCopies(key?: string) {
  return Object.keys(localStorage)
    .flatMap((name) => {
      const [, drawing, time] = COPY_NAME.exec(name) ?? []
      return drawing && (!key || drawing === key)
        ? [{ name, drawing, time: Number(time ?? 0) }]
        : []
    })
    .sort((a, b) => b.time - a.time || (a.name < b.name ? 1 : -1))
}

/**
 * All but the newest `keep` copies of each drawing, oldest first. Something we
 * can't read is never offered to anyone, so it doesn't count as a copy, and it
 * is not ours to remove.
 */
function spareCopies(keep: number, key?: string): StoredCopy[] {
  const copies = listCopies(key)
  const seen = new Map<string, number>()
  return copies
    .filter(({ name, drawing }) => {
      if (copies.filter((copy) => copy.drawing === drawing).length <= keep)
        return false
      if (!readLocal(name)) return false
      const count = (seen.get(drawing) ?? 0) + 1
      seen.set(drawing, count)
      return count > keep
    })
    .reverse()
    .map(({ name }) => ({ name, raw: localStorage.getItem(name) ?? "" }))
}

const isFull = (error: unknown) =>
  ["QuotaExceededError", "NS_ERROR_DOM_QUOTA_REACHED"].includes(
    (error as Error)?.name,
  )

/**
 * Stores something, and if there is no room, removes the oldest set aside
 * copies until there is. The newest copy of each drawing always stays, and so
 * do drafts. Throws if it still doesn't fit.
 */
export function storeLocal(name: string, raw: string) {
  try {
    localStorage.setItem(name, raw)
    return
  } catch (error) {
    if (!isFull(error)) throw error
    const size = (key: string) =>
      key.length + (localStorage.getItem(key)?.length ?? 0)
    const spare = spareCopies(1)
    const used = Object.keys(localStorage).reduce((sum, k) => sum + size(k), 0)
    const others = spare.reduce(
      (sum, copy) => sum - size(copy.name),
      localStorage.getItem(name) === null ? used : used - size(name),
    )
    // Don't give up copies for something that is too large anyway.
    if (others + name.length + raw.length > Math.max(used, STORAGE_LIMIT))
      throw error
    for (const copy of spare) {
      dismissCopy(copy)
      try {
        localStorage.setItem(name, raw)
        return
      } catch (retryError) {
        if (!isFull(retryError)) throw retryError
      }
    }
    throw error
  }
}

/** Drafts are indented, which makes them about half as large again. */
const compact = (raw: string) => JSON.stringify(JSON.parse(raw))

/**
 * Stores a new copy, which replaces `old` if that is still there. A copy never
 * changes once it is stored: other tabs may be removing it at the same time,
 * and its name says how recent it is. Throws if there is no room.
 */
export function storeCopy(
  key: string,
  draft: string,
  old: MaybeStored,
): StoredCopy {
  const raw = compact(draft)
  const time = Math.max(Date.now(), (listCopies(key)[0]?.time ?? 0) + 1)
  // Two tabs can do this in the same millisecond.
  const name = `${key}:stale:${time}:${Math.random().toString(36).slice(2, 8)}`
  try {
    localStorage.setItem(name, raw)
    dismissCopy(old)
  } catch (error) {
    if (!isFull(error)) throw error
    // There may not be enough room for both.
    const wasStored = dismissCopy(old)
    try {
      storeLocal(name, raw)
    } catch (retryError) {
      if (wasStored) localStorage.setItem(old.name, old.raw ?? "")
      throw retryError
    }
  }
  spareCopies(MAX_COPIES, key).forEach(dismissCopy)
  return { name, raw }
}

/**
 * Moves an unsaved draft that no longer fits the server's version out of the
 * way of new edits, here or in other tabs. Every copy gets its own name, so
 * that it never replaces another one, and dismissing it can't affect a newer
 * one. Returns where it can be found.
 */
export function setAsideDraft(
  key: string,
  draft: string | null = null,
): MaybeStored {
  try {
    const raw = draft ?? localStorage.getItem(key)
    if (raw === null) return { name: key, raw }
    // Another tab may have done this already.
    const copy = compact(raw)
    const known = listCopies(key).find(
      ({ name }) => localStorage.getItem(name) === copy,
    )
    if (!known) return storeCopy(key, raw, { name: key, raw })
    dismissCopy({ name: key, raw })
    return { name: known.name, raw: copy }
  } catch {
    /* optional recovery storage */
  }
  return { name: key, raw: draft }
}

/**
 * Stores a tab's unsaved work. If another tab has left a draft under the shared
 * name since, this one gets a name of its own. Throws if there is no room.
 */
export function storeDraft(
  key: string,
  raw: string,
  old: MaybeStored,
): StoredCopy {
  const isShared = old.name === key
  if (!isShared || ![null, old.raw].includes(localStorage.getItem(key)))
    return storeCopy(key, raw, old)
  storeLocal(key, raw)
  return { name: key, raw }
}

/** Copies that were neither dismissed nor recovered, newest first. */
export function readOlderCopies(key: string, version?: number): OlderCopy[] {
  try {
    return [key, ...listCopies(key).map(({ name }) => name)].flatMap((name) => {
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
export function isStored({ name, raw }: MaybeStored) {
  try {
    return raw !== null && localStorage.getItem(name) === raw
  } catch {
    return false
  }
}

/** Removes exactly this copy, not one that has replaced it since. */
export function dismissCopy(copy: MaybeStored) {
  if (!isStored(copy)) return false
  try {
    localStorage.removeItem(copy.name)
    return true
  } catch {
    /* optional recovery storage */
    return false
  }
}

const discardedName = (drawingId: string) => `drawspace:discarded:${drawingId}`

/**
 * Fingerprints of saves that someone chose to leave without, but that may still
 * arrive. In the session storage, which has room when the local storage is full.
 */
export function readDiscarded(drawingId: string): string[] {
  try {
    const raw = sessionStorage.getItem(discardedName(drawingId))
    return raw ? raw.split(",") : []
  } catch {
    return []
  }
}

export function storeDiscarded(drawingId: string, fingerprints: string[]) {
  try {
    if (fingerprints.length)
      sessionStorage.setItem(discardedName(drawingId), fingerprints.join())
    else sessionStorage.removeItem(discardedName(drawingId))
  } catch {
    /* only prevents a false conflict */
  }
}
