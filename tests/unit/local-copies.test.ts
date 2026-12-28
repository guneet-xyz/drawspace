import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  dismissCopy,
  isStored,
  readLocal,
  readOlderCopies,
  setAsideDraft,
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
    Object.defineProperty(storage, name, { value, enumerable: false })
  const storage: Record<string, string> = {}
  define("getItem", (name: string) => storage[name] ?? null)
  define("removeItem", (name: string) => void delete storage[name])
  define("setItem", (name: string, value: string) => {
    const used = Object.entries({ ...storage, [name]: value }).join("").length
    if (used > limit) throw new Error("QuotaExceededError")
    storage[name] = value
  })
  return storage
}

let storage: Record<string, string>
const use = (next: Record<string, string>) => {
  storage = next
  vi.stubGlobal("localStorage", next)
}
const titles = (version = 2) =>
  readOlderCopies(KEY, version).map((copy) => copy.title)

beforeEach(() => use(fakeStorage()))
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
    const name = setAsideDraft(KEY, draft("Mine"))
    expect(storage[name]).toBe(draft("Mine"))
    expect(readLocal(KEY)?.title).toBe("Theirs")
    expect(titles()).toEqual(["Mine"])
  })

  it("doesn't add a copy that another tab has set aside already", () => {
    storage[KEY] = draft("Mine")
    const name = setAsideDraft(KEY)
    expect(setAsideDraft(KEY, draft("Mine"))).toBe(name)
    expect(titles()).toEqual(["Mine"])
  })

  it("leaves the current draft out", () => {
    storage[KEY] = draft("Current", 2)
    expect(titles()).toEqual([])
  })

  it("moves a draft that would not fit in storage twice", () => {
    use(fakeStorage(draft("Large").length * 1.8))
    storage[KEY] = draft("Large")
    setAsideDraft(KEY)
    expect(readLocal(KEY)).toBeNull()
    expect(titles()).toEqual(["Large"])
  })

  it("keeps the draft if it can't be moved, and only dismisses that one", () => {
    use(fakeStorage(KEY.length + 1 + draft("Full").length))
    storage[KEY] = draft("Full")
    expect(setAsideDraft(KEY)).toBe(KEY)
    expect(titles()).toEqual(["Full"])
    const [copy] = readOlderCopies(KEY, 2)
    storage[KEY] = draft("Newer")
    dismissCopy(copy)
    expect(titles()).toEqual(["Newer"])
    dismissCopy(readOlderCopies(KEY, 2)[0])
    expect(Object.keys(storage)).toEqual([])
  })

  it("tells whether exactly this copy is stored", () => {
    expect(isStored(KEY, null)).toBe(false)
    storage[KEY] = draft("Mine")
    expect(isStored(KEY, draft("Mine"))).toBe(true)
    storage[KEY] = draft("Another tab's")
    expect(isStored(KEY, draft("Mine"))).toBe(false)
    dismissCopy({ name: KEY, raw: draft("Mine") })
    expect(readLocal(KEY)?.title).toBe("Another tab's")
  })

  it("copes with storage that is broken or blocked", () => {
    storage[KEY] = "not json"
    expect(titles()).toEqual([])
    vi.stubGlobal("localStorage", undefined)
    setAsideDraft(KEY)
    expect(readLocal(KEY)).toBeNull()
    expect(titles()).toEqual([])
    expect(isStored(KEY, draft("Mine"))).toBe(false)
  })
})
