import type { Scene } from "@/lib/types"
import { sceneSchema } from "@/lib/validation"

export type LocalDrawing = { scene: Scene; title: string; version: number }
export type OlderCopy = LocalDrawing & { name: string; raw: string }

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

/**
 * Moves an unsaved draft that no longer fits the server's version out of the
 * way of new edits. Every copy gets its own name, so that it never replaces
 * another one, and dismissing it can't affect a newer one.
 */
export function setAsideDraft(key: string) {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return
    let time = Date.now()
    while (localStorage.getItem(`${key}:stale:${time}`) !== null) time += 1
    // First, because there may not be enough room for two.
    localStorage.removeItem(key)
    try {
      localStorage.setItem(`${key}:stale:${time}`, raw)
    } catch {
      localStorage.setItem(key, raw)
    }
  } catch {
    /* optional recovery storage */
  }
}

/** Copies that were neither dismissed nor recovered, newest first. */
export function readOlderCopies(key: string, version?: number): OlderCopy[] {
  try {
    const names = Object.keys(localStorage)
      // Older releases kept a single copy, without a time.
      .filter(
        (name) => name === `${key}:stale` || name.startsWith(`${key}:stale:`),
      )
      .sort()
      .reverse()
    return [key, ...names].flatMap((name) => {
      const raw = localStorage.getItem(name)
      const copy = parseLocal(raw)
      // The draft itself only counts if it could not be set aside.
      if (!raw || !copy || (name === key && copy.version === version)) return []
      return [{ ...copy, name, raw }]
    })
  } catch {
    return []
  }
}

/** Removes exactly this copy, not one that has replaced it since. */
export function dismissCopy({ name, raw }: OlderCopy) {
  try {
    if (localStorage.getItem(name) === raw) localStorage.removeItem(name)
  } catch {
    /* optional recovery storage */
  }
}
