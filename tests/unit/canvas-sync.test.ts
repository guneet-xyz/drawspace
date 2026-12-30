import { describe, expect, it, vi } from "vitest"

import {
  buildRecoveryPayload,
  buildSavePayload,
  computeSceneFingerprint,
  fingerprintDrawing,
  isSameDrawing,
  rememberOpenedScene,
} from "../../src/lib/canvas-sync"
import {
  previewSchema,
  saveSchema,
  sceneSchema,
} from "../../src/lib/validation"

const BASE_APP_STATE = {
  viewBackgroundColor: "#ffffff",
  gridSize: 20,
  gridStep: 5,
  gridModeEnabled: false,
  scrollX: 0,
  scrollY: 0,
  zoom: { value: 1 },
  selectedElementIds: {} as Record<string, true>,
  hoveredElementIds: {} as Record<string, true>,
  cursorButton: "up",
  activeTool: { type: "selection" },
  theme: "light",
}

const SAMPLE_FILE = {
  id: "file-1",
  mimeType: "image/png" as const,
  dataURL: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB",
  created: 1700000000000,
  lastRetrieved: 1700000000001,
  version: 1,
}

const SAMPLE_SERIALIZED_SCENE = JSON.stringify(
  {
    type: "excalidraw",
    version: 2,
    source: "https://excalidraw.com",
    elements: [
      {
        id: "rect-1",
        type: "rectangle",
        x: 10,
        y: 20,
        width: 120,
        height: 80,
        version: 2,
        versionNonce: 42,
        isDeleted: false,
      },
    ],
    appState: {
      gridSize: 20,
      gridStep: 5,
      gridModeEnabled: false,
      viewBackgroundColor: "#ffffff",
    },
    files: {
      "file-1": SAMPLE_FILE,
    },
  },
  null,
  2,
)

describe("computeSceneFingerprint", () => {
  it("ignores panning, zooming, pointer, tool, and selection-only appState changes", () => {
    const elements = [
      { id: "el-1", version: 3, versionNonce: 101, isDeleted: false },
    ]
    const files = { "file-1": SAMPLE_FILE }

    const initial = computeSceneFingerprint({
      elements,
      appState: BASE_APP_STATE,
      files,
      sceneVersion: 3,
    })

    const panned = computeSceneFingerprint({
      elements: [...elements],
      appState: {
        ...BASE_APP_STATE,
        scrollX: -480.5,
        scrollY: 312.25,
      },
      files: { ...files },
      sceneVersion: 3,
    })

    const zoomedAndSelected = computeSceneFingerprint({
      elements: [...elements],
      appState: {
        ...BASE_APP_STATE,
        zoom: { value: 2.5 },
        selectedElementIds: { "el-1": true },
        hoveredElementIds: { "el-1": true },
        cursorButton: "down",
        activeTool: { type: "hand" },
        theme: "dark",
      },
      files: { ...files },
      sceneVersion: 3,
    })

    expect(panned).toBe(initial)
    expect(zoomedAndSelected).toBe(initial)
  })

  it("changes when elements are added, edited, deleted, or reordered", () => {
    const baseElements = [
      { id: "el-1", version: 1, versionNonce: 11, isDeleted: false },
    ]
    const base = computeSceneFingerprint({
      elements: baseElements,
      appState: BASE_APP_STATE,
      files: {},
    })

    const added = computeSceneFingerprint({
      elements: [
        ...baseElements,
        { id: "el-2", version: 1, versionNonce: 22, isDeleted: false },
      ],
      appState: BASE_APP_STATE,
      files: {},
    })

    const edited = computeSceneFingerprint({
      elements: [
        { id: "el-1", version: 2, versionNonce: 33, isDeleted: false },
      ],
      appState: BASE_APP_STATE,
      files: {},
    })

    const deleted = computeSceneFingerprint({
      elements: [{ id: "el-1", version: 1, versionNonce: 11, isDeleted: true }],
      appState: BASE_APP_STATE,
      files: {},
    })

    const reordered = computeSceneFingerprint({
      elements: [
        { id: "el-2", version: 1, versionNonce: 22, isDeleted: false },
        ...baseElements,
      ],
      appState: BASE_APP_STATE,
      files: {},
    })

    expect(added).not.toBe(base)
    expect(edited).not.toBe(base)
    expect(deleted).not.toBe(base)
    expect(reordered).not.toBe(added)
  })

  it("changes when persistent appState fields change", () => {
    const base = computeSceneFingerprint({
      elements: [],
      appState: BASE_APP_STATE,
      files: {},
    })

    expect(
      computeSceneFingerprint({
        elements: [],
        appState: { ...BASE_APP_STATE, viewBackgroundColor: "#fef3c7" },
        files: {},
      }),
    ).not.toBe(base)

    expect(
      computeSceneFingerprint({
        elements: [],
        appState: { ...BASE_APP_STATE, gridModeEnabled: true },
        files: {},
      }),
    ).not.toBe(base)

    expect(
      computeSceneFingerprint({
        elements: [],
        appState: { ...BASE_APP_STATE, gridSize: 40 },
        files: {},
      }),
    ).not.toBe(base)

    expect(
      computeSceneFingerprint({
        elements: [],
        appState: { ...BASE_APP_STATE, gridStep: 10 },
        files: {},
      }),
    ).not.toBe(base)
  })

  it("changes when files are added, removed, or updated, and ignores key insertion order", () => {
    const empty = computeSceneFingerprint({
      elements: [],
      appState: BASE_APP_STATE,
      files: {},
    })

    const withOne = computeSceneFingerprint({
      elements: [],
      appState: BASE_APP_STATE,
      files: { "file-1": SAMPLE_FILE },
    })

    const secondFile = {
      ...SAMPLE_FILE,
      id: "file-2",
      created: 1700000000100,
    }

    const withTwoA = computeSceneFingerprint({
      elements: [],
      appState: BASE_APP_STATE,
      files: { "file-1": SAMPLE_FILE, "file-2": secondFile },
    })

    const withTwoB = computeSceneFingerprint({
      elements: [],
      appState: BASE_APP_STATE,
      files: { "file-2": secondFile, "file-1": SAMPLE_FILE },
    })

    const withUpdatedLength = computeSceneFingerprint({
      elements: [],
      appState: BASE_APP_STATE,
      files: {
        "file-1": { ...SAMPLE_FILE, dataURL: `${SAMPLE_FILE.dataURL}AAAA` },
      },
    })

    expect(withOne).not.toBe(empty)
    expect(withTwoA).not.toBe(withOne)
    expect(withTwoA).toBe(withTwoB)
    expect(withUpdatedLength).not.toBe(withOne)
  })
})

describe("rememberOpenedScene", () => {
  const box = {
    id: "box",
    type: "rectangle",
    x: 0,
    y: 0,
    width: 100,
    height: 50,
    strokeColor: "#1e1e1e",
    groupIds: [] as string[],
    index: null as string | null,
    version: 1,
    versionNonce: 0,
    updated: 1,
    isDeleted: false,
  }
  const image = {
    ...box,
    id: "image",
    type: "image",
    fileId: "file-1",
    status: "pending",
  }
  const open = () => ({
    elements: [{ ...box }, { ...image }],
    appState: { ...BASE_APP_STATE },
    files: { "file-1": { ...SAMPLE_FILE } } as Record<
      string,
      Omit<typeof SAMPLE_FILE, "mimeType"> & { mimeType: string }
    >,
  })

  it("ignores what loading and viewing change", () => {
    const opened = open()
    const isAsOpened = rememberOpenedScene(opened)
    expect(isAsOpened(opened)).toBe(true)
    expect(
      isAsOpened({
        elements: opened.elements.map((element, i) => ({
          ...element,
          index: `a${i}`,
          version: 2,
          versionNonce: 99 + i,
          updated: 1700000000000,
          ...(element.type === "image" && { status: "error" }),
        })),
        appState: {
          ...opened.appState,
          scrollX: 300,
          zoom: { value: 2 },
          selectedElementIds: { box: true },
          theme: "dark",
        } as typeof opened.appState,
        files: { ...opened.files },
      }),
    ).toBe(true)

    // Excalidraw rewrites SVG files inside the object it was given.
    opened.files["file-1"].dataURL += "AAAA"
    opened.files["file-1"].version += 1
    expect(isAsOpened(opened)).toBe(true)
  })

  it("compares with what was opened even if elements are changed in place", () => {
    const opened = open()
    const isAsOpened = rememberOpenedScene(opened)
    opened.elements[0].x = 1
    expect(isAsOpened(opened)).toBe(false)
  })

  it("notices every kind of edit, including in the first change", () => {
    const opened = open()
    const isAsOpened = rememberOpenedScene(opened)
    const [first, second] = opened.elements
    const edits: Record<string, object> = {
      add: { elements: [first, second, { ...box, id: "new" }] },
      remove: { elements: [second] },
      "mark as deleted": { elements: [{ ...first, isDeleted: true }, second] },
      "delete everything": { elements: [] },
      reorder: { elements: [second, first] },
      move: { elements: [{ ...first, x: 0.5 }, second] },
      resize: { elements: [{ ...first, width: 101 }, second] },
      recolour: { elements: [{ ...first, strokeColor: "#e03131" }, second] },
      group: { elements: [{ ...first, groupIds: ["g"] }, second] },
      "add a field": { elements: [{ ...first, link: "https://a.b" }, second] },
      "swap image": { elements: [first, { ...second, fileId: "file-2" }] },
      background: {
        appState: { ...opened.appState, viewBackgroundColor: "#000000" },
      },
      grid: { appState: { ...opened.appState, gridModeEnabled: true } },
      "replace image data": {
        files: { "file-1": { ...SAMPLE_FILE, dataURL: "data:image/png;AA" } },
      },
      "remove image data": { files: {} },
    }
    for (const [name, edit] of Object.entries(edits))
      expect(isAsOpened({ ...opened, ...edit }), name).toBe(false)
  })

  it("notices image data that was missing when the drawing was opened", () => {
    const opened = { ...open(), files: {} }
    const isAsOpened = rememberOpenedScene(opened)
    expect(isAsOpened(opened)).toBe(true)
    expect(isAsOpened({ ...opened, files: { "file-1": SAMPLE_FILE } })).toBe(
      false,
    )
  })
})

describe("previewSchema", () => {
  it("has the same limits as a normal save and drops everything else", () => {
    const thumbnail = "data:image/png;base64,aGVsbG8="
    expect(
      previewSchema.parse({ version: 1, thumbnail, title: "No", scene: {} }),
    ).toEqual({ version: 1, thumbnail })
    const tooLong = `data:image/png;base64,${"A".repeat(300000)}`
    for (const invalid of [
      { thumbnail },
      { version: 0, thumbnail },
      { version: 1 },
      { version: 1, thumbnail: null },
      { version: 1, thumbnail: "data:image/svg+xml;base64,aGVsbG8=" },
      { version: 1, thumbnail: tooLong },
    ])
      expect(previewSchema.safeParse(invalid).success).toBe(false)
    expect(
      saveSchema.safeParse({ version: 1, thumbnail: tooLong }).success,
    ).toBe(false)
  })
})

describe("buildRecoveryPayload", () => {
  it("produces valid readLocal/sceneSchema JSON with special characters in title without reparsing the scene", () => {
    const parseSpy = vi.spyOn(JSON, "parse")
    const title = 'Quote "hello" \\ slash\nline 2\t日本語 🎨'
    const raw = buildRecoveryPayload({
      sceneJson: SAMPLE_SERIALIZED_SCENE,
      title,
      version: 7,
    })
    expect(parseSpy).not.toHaveBeenCalled()
    parseSpy.mockRestore()

    const parsed = JSON.parse(raw)
    expect(parsed.title).toBe(title)
    expect(parsed.version).toBe(7)
    expect(Number(parsed.version) || 1).toBe(7)

    const validatedScene = sceneSchema.safeParse(parsed.scene)
    expect(validatedScene.success).toBe(true)
    if (validatedScene.success) {
      expect(validatedScene.data.elements).toHaveLength(1)
      expect(validatedScene.data.files["file-1"]?.id).toBe("file-1")
    }
  })

  it("serializes null and undefined versions cleanly for readLocal compatibility", () => {
    for (const version of [null, undefined, Number.NaN]) {
      const raw = buildRecoveryPayload({
        sceneJson: SAMPLE_SERIALIZED_SCENE,
        title: "Guest sketch",
        version,
      })
      const parsed = JSON.parse(raw)
      expect(parsed.version).toBeNull()
      expect(Number(parsed.version) || 1).toBe(1)
      expect(sceneSchema.safeParse(parsed.scene).success).toBe(true)
    }
  })

  it("rejects an empty scene JSON string", () => {
    expect(() =>
      buildRecoveryPayload({
        sceneJson: "",
        title: "Broken",
        version: 1,
      }),
    ).toThrow(/empty/i)
  })
})

describe("buildSavePayload", () => {
  it("builds a valid saveSchema PATCH body without reparsing the scene", () => {
    const parseSpy = vi.spyOn(JSON, "parse")
    const raw = buildSavePayload({
      sceneJson: SAMPLE_SERIALIZED_SCENE,
      title: 'Architecture "v2"\nDraft',
      version: 3,
      thumbnail: "data:image/png;base64,aGVsbG8=",
    })
    expect(parseSpy).not.toHaveBeenCalled()
    parseSpy.mockRestore()

    const parsed = JSON.parse(raw)
    const validated = saveSchema.safeParse(parsed)
    expect(validated.success).toBe(true)
    if (validated.success) {
      expect(validated.data.version).toBe(3)
      expect(validated.data.title).toBe('Architecture "v2"\nDraft')
      expect(validated.data.thumbnail).toBe("data:image/png;base64,aGVsbG8=")
      expect(validated.data.scene?.elements).toHaveLength(1)
    }
  })

  it("accepts a null thumbnail", () => {
    const raw = buildSavePayload({
      sceneJson: SAMPLE_SERIALIZED_SCENE,
      title: "Untitled drawing",
      version: 1,
      thumbnail: null,
    })
    const validated = saveSchema.safeParse(JSON.parse(raw))
    expect(validated.success).toBe(true)
  })
})

describe("isSameDrawing", () => {
  const drawing = (change: Record<string, unknown> = {}, title = "Plan") => ({
    title,
    scene: {
      elements: [{ id: "a", x: 1, groupIds: [] }],
      appState: { viewBackgroundColor: "#ffffff", gridSize: 20 },
      files: { "file-1": SAMPLE_FILE },
      ...change,
    },
  })

  it("recognises our own save, however the server wrote it down", () => {
    const stored = drawing(
      {
        elements: [{ groupIds: [], x: 1, id: "a" }],
        appState: { gridSize: 20, viewBackgroundColor: "#ffffff" },
        files: { "file-1": { ...SAMPLE_FILE, lastRetrieved: 1800000000000 } },
      },
      "Plan ",
    )
    expect(isSameDrawing(drawing(), stored)).toBe(true)
    expect(fingerprintDrawing(drawing())).toBe(fingerprintDrawing(stored))
  })

  it.each([
    ["title", drawing({}, "Other")],
    ["shape", drawing({ elements: [{ id: "a", x: 2, groupIds: [] }] })],
    ["missing shape", drawing({ elements: [] })],
    ["background", drawing({ appState: { viewBackgroundColor: "#000000" } })],
    ["missing image", drawing({ files: {} })],
    [
      "image",
      drawing({
        files: { "file-1": { ...SAMPLE_FILE, dataURL: "data:image/png,x" } },
      }),
    ],
  ])("notices another %s", (_, other) => {
    expect(isSameDrawing(drawing(), other)).toBe(false)
    expect(isSameDrawing(other, drawing())).toBe(false)
  })
})
