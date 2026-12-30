import type { Scene } from "@/lib/types"

export const RECOVERY_DEBOUNCE_MS = 600
export const AUTOSAVE_DEBOUNCE_MS = 1200

/**
 * Excalidraw `appState` keys persisted by `serializeAsJSON(..., "local")`
 * (`APP_STATE_STORAGE_CONF[key].export === true`).
 * Ephemeral viewport, pointer, tool, and selection fields are excluded so
 * panning, zooming, hovering, and selection changes do not dirty the scene.
 */
export const PERSISTENT_APP_STATE_KEYS = [
  "viewBackgroundColor",
  "gridSize",
  "gridStep",
  "gridModeEnabled",
] as const

export type FingerprintElement = {
  id?: string
  version: number
  versionNonce?: number
  isDeleted?: boolean
}

export type FingerprintAppState = {
  viewBackgroundColor?: string
  gridSize?: number | null
  gridStep?: number | null
  gridModeEnabled?: boolean
}

export type FingerprintFile = {
  id?: string
  mimeType?: string
  created?: number
  lastRetrieved?: number
  version?: number
  dataURL?: string
}

export type SceneFingerprintInput<
  TAppState extends FingerprintAppState = FingerprintAppState,
> = {
  elements: readonly FingerprintElement[]
  appState: TAppState
  files: Record<string, FingerprintFile | undefined>
  /**
   * Optional precomputed scene version from Excalidraw's `getSceneVersion(elements)`.
   * Falls back to summing `element.version` when omitted.
   */
  sceneVersion?: number
}

function mixHash(hash: number, value: number): number {
  return (((hash << 5) + hash) ^ (value | 0)) | 0
}

function hashString(hash: number, value: string): number {
  let next = mixHash(hash, value.length)
  for (let i = 0; i < value.length; i += 1) {
    next = mixHash(next, value.charCodeAt(i))
  }
  return next
}

/**
 * Computes a lightweight, deterministic fingerprint of the persistent Excalidraw
 * scene without serializing element payloads or multi-megabyte image data URLs.
 */
export function computeSceneFingerprint<
  TAppState extends FingerprintAppState = FingerprintAppState,
>({
  elements,
  appState,
  files,
  sceneVersion,
}: SceneFingerprintInput<TAppState>): string {
  let computedVersion = 0
  let activeCount = 0
  let elementsHash = 5381

  for (let i = 0; i < elements.length; i += 1) {
    const element = elements[i]
    const version = element.version ?? 0
    computedVersion += version
    if (!element.isDeleted) activeCount += 1
    elementsHash = mixHash(elementsHash, version)
    elementsHash = mixHash(elementsHash, element.versionNonce ?? 0)
    elementsHash = mixHash(elementsHash, element.isDeleted ? 1 : 0)
    if (element.id) {
      elementsHash = hashString(elementsHash, element.id)
    }
  }

  const effectiveVersion = sceneVersion ?? computedVersion
  const appStatePart = JSON.stringify([
    appState.viewBackgroundColor ?? null,
    appState.gridSize ?? null,
    appState.gridStep ?? null,
    appState.gridModeEnabled ?? null,
  ])

  const fileKeys = Object.keys(files)
  let filesPart = ""
  if (fileKeys.length > 0) {
    fileKeys.sort()
    const fileEntries = new Array(fileKeys.length)
    for (let i = 0; i < fileKeys.length; i += 1) {
      const key = fileKeys[i]
      const file = files[key]
      fileEntries[i] = file
        ? [
            key,
            file.id ?? "",
            file.mimeType ?? "",
            file.created ?? 0,
            file.version ?? 0,
            file.lastRetrieved ?? 0,
            file.dataURL?.length ?? 0,
          ]
        : [key, null]
    }
    filesPart = JSON.stringify(fileEntries)
  }

  return `${effectiveVersion}:${elements.length}:${activeCount}:${elementsHash >>> 0}|${appStatePart}|${filesPart}`
}

/**
 * Element fields that loading a drawing can change on its own. Excalidraw
 * renumbers `index`, and with it the version fields, when an index is missing;
 * the order of the array is what counts. It sets `status` when an image can't be
 * shown, and `lastCommittedPoint` is only used while drawing a line.
 */
const LOAD_ELEMENT_KEYS = new Set([
  "version",
  "versionNonce",
  "updated",
  "index",
  "status",
  "lastCommittedPoint",
])

type SceneContent = Pick<
  SceneFingerprintInput,
  "elements" | "appState" | "files"
>

function describeContent({ elements, appState }: SceneContent): string {
  return JSON.stringify([
    PERSISTENT_APP_STATE_KEYS.map((key) => appState[key] ?? null),
    elements
      .filter((element) => !element.isDeleted)
      .map((element) =>
        Object.entries(element)
          .filter(
            ([key, value]) =>
              value !== undefined && !LOAD_ELEMENT_KEYS.has(key),
          )
          .sort(([a], [b]) => (a < b ? -1 : 1)),
      ),
  ])
}

/**
 * Remembers what a drawing contains when it is opened, and returns a check for
 * whether a later scene still contains the same. Unlike the fingerprint, it
 * compares the content itself, so Excalidraw's changes while loading don't look
 * like edits, and an edit made before its first change event still does.
 *
 * `opened` must be restored the way Excalidraw does it, before Excalidraw gets
 * it, and hold the same file objects that Excalidraw is given.
 */
export function rememberOpenedScene(
  opened: SceneContent,
): (current: SceneContent) => boolean {
  const content = describeContent(opened)
  const openedFiles = new Map<string | undefined, FingerprintFile>()
  for (const file of Object.values(opened.files)) {
    if (file && !openedFiles.has(file.id)) openedFiles.set(file.id, file)
  }
  return (current) =>
    current.elements.every((element) => {
      const { fileId } = element as { fileId?: string | null }
      if (element.isDeleted || !fileId) return true
      const before = openedFiles.get(fileId)
      const after = current.files[fileId]
      // Excalidraw rewrites SVG images inside the object it was given, so the
      // same object is always the same image.
      return (
        before === after ||
        (before?.dataURL === after?.dataURL &&
          before?.mimeType === after?.mimeType)
      )
    }) && describeContent(current) === content
}

/**
 * Wraps an already-serialized Excalidraw scene JSON string into the
 * `{ scene, title, version }` localStorage recovery format without parsing
 * and re-stringifying the scene payload.
 */
export function buildRecoveryPayload(input: {
  sceneJson: string
  title: string
  version: number | null | undefined
}): string {
  if (!input.sceneJson) {
    throw new Error("Scene JSON must not be empty")
  }
  const version =
    typeof input.version === "number" && Number.isFinite(input.version)
      ? input.version
      : null
  return `{"scene":${input.sceneJson},"title":${JSON.stringify(input.title)},"version":${JSON.stringify(version)}}`
}

/**
 * Wraps an already-serialized Excalidraw scene JSON string into the
 * `PATCH /api/drawings/:id` request body without parsing and re-stringifying
 * the scene payload.
 */
export function buildSavePayload(input: {
  sceneJson: string
  title: string
  version: number
  thumbnail: string | null
}): string {
  if (!input.sceneJson) {
    throw new Error("Scene JSON must not be empty")
  }
  return `{"scene":${input.sceneJson},"title":${JSON.stringify(input.title)},"version":${JSON.stringify(input.version)},"thumbnail":${JSON.stringify(input.thumbnail)}}`
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>]
  const keys = Object.keys(x)
  return (
    keys.length === Object.keys(y).length &&
    keys.every((key) => key in y && sameJson(x[key], y[key]))
  )
}

type Drawing = { title: string; scene: Scene }

const describeFiles = ({ scene }: Drawing) =>
  Object.fromEntries(
    Object.entries(scene.files).map(([key, file]) => [
      key,
      (file as FingerprintFile).dataURL,
    ]),
  )

/** The same for copies that `isSameDrawing` finds the same. */
export function fingerprintDrawing(drawing: Drawing): string {
  const { elements, appState } = drawing.scene
  const text = JSON.stringify(
    [drawing.title.trim(), elements, appState, describeFiles(drawing)],
    (_, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)),
          )
        : value,
  )
  return [5381, 52711]
    .map((seed) => (hashString(seed, text) >>> 0).toString(36))
    .join("-")
}

/**
 * Whether two copies of a drawing are the same. Tells a save that arrived
 * without us hearing back from someone else's change.
 */
export function isSameDrawing(a: Drawing, b: Drawing): boolean {
  return (
    a.title.trim() === b.title.trim() &&
    sameJson(a.scene.elements, b.scene.elements) &&
    sameJson(a.scene.appState, b.scene.appState) &&
    sameJson(describeFiles(a), describeFiles(b))
  )
}
