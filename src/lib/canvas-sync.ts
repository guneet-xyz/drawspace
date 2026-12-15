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
