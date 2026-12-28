import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  dismissCopy,
  isStored,
  MAX_COPIES,
  readLocal,
  readOlderCopies,
  setAsideDraft,
  storeCopy,
  storeDraft,
  storeLocal,
} from "../../src/lib/local-copies"

const KEY = "drawspace:recovery:drawing"
const draft = (title: string, version = 1) =>
  JSON.stringify({
    scene: { elements: [], appState: {}, files: {} },
    title,
    version,
  })

/** Like a browser's storage: names are own properties and space is limited. */
function fakeStorage(limit = Infinity) {
  const define = (name: string, value: unknown) =>
    Object.defineProperty(storage, name, {
      value,
      enumerable: false,
      configurable: true,
    })
  const storage: Record<string, string> = {}
  define("getItem", (name: string) => storage[name] ?? null)
  define("removeItem", (name: string) => void delete storage[name])
  define("setItem", (name: string, value: string) => {
    const used = Object.entries({ ...storage, [name]: value }).join("").length
    if (used > limit)
      throw new DOMException("No room left", "QuotaExceededError")
    storage[name] = value
  })
  return storage
}

let storage: Record<string, string>
const setStorage = (next: Record<string, string>) => {
  storage = next
  vi.stubGlobal("localStorage", next)
}
const titles = (version = 2) =>
  readOlderCopies(KEY, version).map((copy) => copy.title)

beforeEach(() => setStorage(fakeStorage()))
afterEach(() => vi.unstubAllGlobals())

describe("older local copies", () => {
  it("offers a set aside draft until it is dismissed", () => {
    storage[KEY] = draft("Mine")
    setAsideDraft(KEY)
    expect(readLocal(KEY)).toBeNull()
    setAsideDraft(KEY)
    expect(titles()).toEqual(["Mine"])
    dismissCopy(readOlderCopies(KEY, 2)[0])
    expect(titles()).toEqual([])
    expect(Object.keys(storage)).toEqual([])
  })

  it("never replaces a copy that is still waiting", () => {
    vi.spyOn(Date, "now").mockReturnValue(1800000000000)
    storage[`${KEY}:stale`] = draft("From an older release")
    storage["drawspace:recovery:other:stale:1"] = draft("Another drawing")
    for (const title of ["First", "Second"]) {
      storage[KEY] = draft(title)
      setAsideDraft(KEY)
    }
    expect(titles()).toEqual(["Second", "First", "From an older release"])
    dismissCopy(readOlderCopies(KEY, 2)[0])
    expect(titles()).toEqual(["First", "From an older release"])
    vi.restoreAllMocks()
  })

  it("sets aside this tab's draft, not one another tab has stored since", () => {
    storage[KEY] = draft("Theirs", 2)
    const { name } = setAsideDraft(KEY, draft("Mine"))
    expect(storage[name]).toBe(draft("Mine"))
    expect(readLocal(KEY)?.title).toBe("Theirs")
    expect(titles()).toEqual(["Mine"])
  })

  it("doesn't add a copy that another tab has set aside already", () => {
    storage[KEY] = draft("Mine")
    const copy = setAsideDraft(KEY)
    expect(setAsideDraft(KEY, draft("Mine"))).toEqual(copy)
    expect(titles()).toEqual(["Mine"])
  })

  it("leaves the current draft out", () => {
    storage[KEY] = draft("Current", 2)
    expect(titles()).toEqual([])
  })

  it("moves a draft that would not fit in storage twice", () => {
    setStorage(fakeStorage(draft("Large").length * 1.8))
    storage[KEY] = draft("Large")
    setAsideDraft(KEY)
    expect(readLocal(KEY)).toBeNull()
    expect(titles()).toEqual(["Large"])
  })

  it("keeps the draft if it can't be moved, and only dismisses that one", () => {
    setStorage(fakeStorage(KEY.length + 1 + draft("Full").length))
    storage[KEY] = draft("Full")
    expect(setAsideDraft(KEY).name).toBe(KEY)
    expect(titles()).toEqual(["Full"])
    const [copy] = readOlderCopies(KEY, 2)
    storage[KEY] = draft("Newer")
    dismissCopy(copy)
    expect(titles()).toEqual(["Newer"])
    dismissCopy(readOlderCopies(KEY, 2)[0])
    expect(Object.keys(storage)).toEqual([])
  })

  it("tells whether exactly this copy is stored", () => {
    expect(isStored({ name: KEY, raw: null })).toBe(false)
    storage[KEY] = draft("Mine")
    expect(isStored({ name: KEY, raw: draft("Mine") })).toBe(true)
    storage[KEY] = draft("Another tab's")
    expect(isStored({ name: KEY, raw: draft("Mine") })).toBe(false)
    dismissCopy({ name: KEY, raw: draft("Mine") })
    expect(readLocal(KEY)?.title).toBe("Another tab's")
  })

  it("gives the copy of a tab that keeps editing a newer name", () => {
    storage[KEY] = draft("Mine")
    const mine = setAsideDraft(KEY)
    storage[KEY] = draft("Theirs")
    setAsideDraft(KEY)
    expect(titles()).toEqual(["Theirs", "Mine"])
    const newer = storeCopy(KEY, draft("Mine, edited"), mine)
    expect(titles()).toEqual(["Mine, edited", "Theirs"])
    // Nothing can remove it by its old name.
    dismissCopy({ name: mine.name, raw: newer.raw })
    expect(storage[newer.name]).toBe(draft("Mine, edited"))
  })

  it("never overwrites the draft of another tab", () => {
    const nothing = { name: KEY, raw: null }
    const theirs = storeDraft(KEY, draft("Theirs", 2), nothing)
    expect(theirs.name).toBe(KEY)
    // Its own draft is updated in place.
    const edited = storeDraft(KEY, draft("Theirs, edited", 2), theirs)
    expect(Object.keys(storage)).toEqual([KEY])

    let mine = storeDraft(KEY, draft("Mine"), nothing)
    mine = storeDraft(KEY, draft("Mine, edited"), mine)
    expect(setAsideDraft(KEY, mine.raw)).toEqual(mine)
    expect(readLocal(KEY)?.title).toBe("Theirs, edited")
    expect(titles()).toEqual(["Mine, edited"])
    // Each tab only clears its own.
    dismissCopy(mine)
    expect(Object.keys(storage)).toEqual([KEY])
    dismissCopy(edited)
    expect(Object.keys(storage)).toEqual([])
  })

  it("stays newest first when the clock goes back", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1800000000000)
    storage[KEY] = draft("First")
    setAsideDraft(KEY)
    now.mockReturnValue(1700000000000)
    storage[KEY] = draft("Second")
    setAsideDraft(KEY)
    expect(titles()).toEqual(["Second", "First"])
    vi.restoreAllMocks()
  })

  it("stores copies without the indentation of drafts", () => {
    storage[KEY] = JSON.stringify(JSON.parse(draft("Mine")), null, 2)
    const { name, raw } = setAsideDraft(KEY)
    expect(storage).toEqual({ [name]: draft("Mine") })
    expect(raw).toBe(draft("Mine"))
  })

  it("keeps a few copies per drawing", () => {
    storage[`${KEY}:stale:1`] = "unreadable"
    storage["drawspace:recovery:other:stale:1"] = draft("Another drawing")
    const all = Array.from({ length: MAX_COPIES + 2 }, (_, i) => `Copy ${i}`)
    for (const title of all) {
      storage[KEY] = draft(title)
      setAsideDraft(KEY)
    }
    expect(titles()).toEqual(all.reverse().slice(0, MAX_COPIES))
    expect(storage[`${KEY}:stale:1`]).toBe("unreadable")
    expect(storage["drawspace:recovery:other:stale:1"]).toBeDefined()
  })
})

describe("full storage", () => {
  const MB = 1024 * 1024
  const A = "drawspace:recovery:a"
  const B = "drawspace:recovery:b"
  const large = (title: string, size = 0.6 * MB) =>
    draft(title + " ".repeat(size - draft(title).length))
  const others = {
    "drawspace:guest": large("Guest"),
    "drawspace:recovery:c": large("Draft"),
    "drawspace:recovery:d:stale:0:x:y": large("Not a name of ours"),
    "another-app:stale:1": large("Not ours"),
  }
  /** Fills all but `room` of the storage around these entries. */
  function fill(entries: Record<string, string>, room = 0) {
    const used = Object.entries(entries).join("").length
    setStorage(fakeStorage(used + room))
    for (const [name, value] of Object.entries(entries)) storage[name] = value
  }
  const removed = (before: object) =>
    Object.keys(before).filter((name) => !(name in storage))

  it("removes the oldest copies first, whatever drawing they are of", () => {
    const entries = {
      ...others,
      [`${A}:stale`]: large("Oldest of A"),
      [`${B}:stale:20:x`]: large("Oldest of B"),
      [`${A}:stale:30`]: large("Second of A"),
      [`${A}:stale:100:x`]: large("Newest of A"),
      [`${B}:stale:90:x`]: large("Newest of B"),
    }
    const order = [`${A}:stale`, `${B}:stale:20:x`, `${A}:stale:30`]
    for (const count of [1, 2, 3]) {
      fill(entries)
      storeLocal(KEY, large("New", (count - 0.5) * 0.6 * MB))
      expect(removed(entries)).toEqual(order.slice(0, count))
      expect(readLocal(KEY)?.title).toMatch(/^New/)
    }
    // Nothing that is left may go.
    const left = Object.keys(storage)
    expect(() => storeLocal(B, large("Too much"))).toThrow("No room left")
    expect(Object.keys(storage)).toEqual(left)
  })

  it("removes nothing if there is room", () => {
    const entries = {
      [`${A}:stale:1`]: draft("Old"),
      [`${A}:stale:2`]: draft("New"),
    }
    fill(entries, MB)
    storeLocal(KEY, draft("Draft"))
    expect(removed(entries)).toEqual([])
  })

  it("gives nothing up for a drawing that can never fit", () => {
    const entries = {
      ...others,
      [`${A}:stale:1`]: large("Old"),
      [`${A}:stale:2`]: large("New"),
    }
    fill(entries)
    expect(() => storeLocal(KEY, large("Huge", 5 * MB))).toThrow("No room left")
    expect(removed(entries)).toEqual([])
  })

  it("doesn't take something unreadable for the newest copy", () => {
    const entries = {
      [`${A}:stale:1`]: large("Oldest"),
      [`${A}:stale:2`]: large("Newest that can be read"),
      [`${A}:stale:3`]: "{".repeat(MB),
    }
    fill(entries)
    storeLocal(KEY, large("Draft"))
    expect(removed(entries)).toEqual([`${A}:stale:1`])
    expect(() => storeLocal(B, large("Draft"))).toThrow("No room left")
    expect(removed(entries)).toEqual([`${A}:stale:1`])
  })

  it("makes room when setting a draft aside or updating a copy", () => {
    const entries = {
      [`${A}:stale:1`]: large("Oldest of A"),
      [`${A}:stale:2`]: large("Newest of A"),
      [`${B}:stale:1`]: large("Only one of B"),
      [KEY]: large("Theirs"),
    }
    // Room for a longer name, but not for a copy.
    fill(entries, 100)
    const mine = setAsideDraft(KEY, large("Mine"))
    expect(removed(entries)).toEqual([`${A}:stale:1`])
    expect(titles(1)).toEqual([expect.stringMatching(/^Mine/)])

    // Too large now, so the copy from before the edit stays.
    expect(() => storeCopy(KEY, large("Mine", MB), mine)).toThrow(
      "No room left",
    )
    expect(storage[mine.name]).toBe(mine.raw)
  })

  it("only removes copies for lack of room", () => {
    const entries = {
      [`${A}:stale:1`]: draft("1"),
      [`${A}:stale:2`]: draft("2"),
    }
    fill(entries)
    Object.defineProperty(storage, "setItem", {
      value: () => {
        throw new DOMException("Blocked", "SecurityError")
      },
    })
    expect(() => storeLocal(KEY, draft("Draft"))).toThrow("Blocked")
    expect(removed(entries)).toEqual([])
  })
})

describe("unusable storage", () => {
  it("copes with storage that is broken or blocked", () => {
    storage[KEY] = "not json"
    expect(titles()).toEqual([])
    vi.stubGlobal("localStorage", undefined)
    setAsideDraft(KEY)
    expect(readLocal(KEY)).toBeNull()
    expect(titles()).toEqual([])
    expect(isStored({ name: KEY, raw: draft("Mine") })).toBe(false)
  })
})
