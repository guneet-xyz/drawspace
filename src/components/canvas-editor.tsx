"use client"

import {
  Excalidraw,
  exportToBlob,
  exportToSvg,
  getNonDeletedElements,
  getSceneVersion,
  MainMenu,
  restore,
  serializeAsJSON,
} from "@excalidraw/excalidraw"
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types"
import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
} from "@excalidraw/excalidraw/types"
import {
  ArrowLeft,
  ChevronDown,
  Cloud,
  CloudUpload,
  Download,
  Eye,
  HardDrive,
  Loader2,
  LogIn,
  Share2,
  TriangleAlert,
  X,
} from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
} from "react"
import { flushSync } from "react-dom"
import { toast } from "sonner"

import { LeaveDialog, type LeaveStep } from "@/components/leave-dialog"
import { Logo } from "@/components/logo"
import { ShareDialog } from "@/components/share-dialog"
import { ThemeMenu } from "@/components/theme-menu"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { api, ApiError, json } from "@/lib/api-client"
import {
  AUTOSAVE_DEBOUNCE_MS,
  buildRecoveryPayload,
  buildSavePayload,
  computeSceneFingerprint,
  fingerprintDrawing,
  isSameDrawing,
  RECOVERY_DEBOUNCE_MS,
  rememberOpenedScene,
} from "@/lib/canvas-sync"
import {
  leftMessage,
  rememberLeft,
  useAnnounceAccount,
  type LeftDrawing,
} from "@/lib/left-drawings"
import {
  dismissCopy,
  isStored,
  readDiscarded,
  readLocal,
  readOlderCopies,
  setAsideDraft,
  storeDiscarded,
  storeDraft,
  storeLocal,
} from "@/lib/local-copies"
import type { DrawingDocument, Scene } from "@/lib/types"
import { useHistoryGuard } from "@/lib/use-history-guard"
import {
  getResolvedTheme,
  setThemePreference,
  useResolvedTheme,
  useThemePreference,
} from "@/lib/use-theme"
import { cn } from "@/lib/utils"

import "@excalidraw/excalidraw/index.css"

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH: string
  }
}
if (typeof window !== "undefined")
  window.EXCALIDRAW_ASSET_PATH = "/excalidraw-assets/"

export type EditorProps = {
  mode: "saved" | "guest" | "shared"
  drawingId?: string
  userId?: string
  workspaceId?: string
  workspaceName?: string
  title?: string
  scene?: Scene
  version?: number
  hasPreview?: boolean
  readOnly?: boolean
}
type Status = "saved" | "unsaved" | "saving" | "error" | "conflict"
const PREVIEW_WAIT_MS = 1000
/** From this size on, preparing a save can freeze the page for a moment. */
const LARGE_DRAWING = 1_000_000
/** How long to wait for the server before saying so, and before going on. */
const LEAVE_NOTICE_MS = 1000
const LEAVE_WAIT_MS = 5000
/** Preparing a large drawing doesn't count, unless it takes longer than this. */
const LEAVE_PREPARE_MS = 10000
/** Long enough to read the notice. */
const LEAVE_NOTICE_MIN_MS = 1000
const EMPTY_SCENE: Scene = {
  elements: [],
  appState: { viewBackgroundColor: "#ffffff" },
  files: {},
}

/** `hasAsked`: the question is open, but a later save can still settle it. */
type Leaving = { go: () => void; hasAsked?: boolean }
type Sent = { title: string; scene: Scene | string }
type LeftEditor = {
  /** The copy of its latest edit, if there is one. */
  draft: () => string | null
  /** What may have arrived, or still can. */
  sent: () => Sent[]
  /** Leaves everything else to the new editor. */
  takeOver: () => void
  abort: () => void
}
/** Editors that were left while they were still saving, by drawing. */
const leftEditors = new Map<string, LeftEditor>()

const parseSent = ({ title, scene }: Sent) => ({
  title,
  scene: typeof scene === "string" ? (JSON.parse(scene) as Scene) : scene,
})

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** Until the page shows its latest state, which hidden pages never do. */
const nextPaint = () =>
  Promise.race([
    new Promise((resolve) =>
      requestAnimationFrame(() => setTimeout(resolve, 0)),
    ),
    wait(document.hidden ? 0 : 1000),
  ])

/** Roughly how many characters a drawing has, without the work of saving it. */
function estimateSize({
  elements,
  files,
}: {
  elements: readonly OrderedExcalidrawElement[]
  files: BinaryFiles
}) {
  let size = 0
  for (const element of elements)
    size += 600 + ("points" in element ? element.points.length * 60 : 0)
  for (const file of Object.values(files)) size += file.dataURL.length
  return size
}

/** Returns null if there is nothing to show or the preview can't be made. */
async function renderPreview(
  editor: Pick<
    ExcalidrawImperativeAPI,
    "getSceneElements" | "getAppState" | "getFiles"
  > | null,
) {
  if (!editor?.getSceneElements().length) return null
  try {
    const blob = await exportToBlob({
      elements: editor.getSceneElements(),
      appState: {
        ...editor.getAppState(),
        exportBackground: true,
        // Everyone in the workspace sees this preview, so keep it light
        // even after someone used Excalidraw's dark export option.
        exportWithDarkMode: false,
      },
      files: editor.getFiles(),
      maxWidthOrHeight: 480,
    })
    const preview = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as string)
      reader.onerror = reject
      reader.readAsDataURL(blob)
    })
    return preview.length > 300000 ? null : preview
  } catch {
    return null
  }
}

/** What Excalidraw's keyboard shortcuts need to have the focus. */
const findCanvas = () =>
  document.querySelector<HTMLElement>(".canvas-shell .excalidraw-container")

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// Replaces Excalidraw's own action, which would change only the canvas. This
// covers its keyboard shortcut wherever Excalidraw accepts it.
const toggleThemeAction: Parameters<
  ExcalidrawImperativeAPI["registerAction"]
>[0] = {
  name: "toggleTheme",
  label: "buttons.darkMode",
  viewMode: true,
  trackEvent: false,
  keyTest: (event) => event.altKey && event.shiftKey && event.code === "KeyD",
  perform: () => {
    setThemePreference(getResolvedTheme() === "dark" ? "light" : "dark")
    return false
  },
}

export default function CanvasEditor(props: EditorProps) {
  const {
    mode,
    drawingId,
    userId,
    workspaceId,
    workspaceName,
    hasPreview = false,
    readOnly = false,
  } = props
  const router = useRouter()
  const theme = useResolvedTheme()
  const themePreference = useThemePreference()
  const key =
    mode === "guest" ? "drawspace:guest" : `drawspace:recovery:${drawingId}`
  const [initial] = useState(() => {
    let local = mode !== "shared" && !readOnly ? readLocal(key) : null
    // The save arrived after all, so there is nothing to recover.
    if (
      mode === "saved" &&
      local &&
      local.version !== props.version &&
      props.scene &&
      isSameDrawing(local, { title: props.title ?? "", scene: props.scene })
    ) {
      dismissCopy({ name: key, raw: local.raw })
      local = null
    }
    const left = drawingId ? leftEditors.get(drawingId) : undefined
    const compatible =
      mode === "guest" ||
      local?.version === props.version ||
      // The server has an earlier save of ours, and this edit was made after it.
      Boolean(
        local &&
        props.scene &&
        left?.draft() === local.raw &&
        left.sent().some((sent) =>
          isSameDrawing(parseSent(sent), {
            title: props.title ?? "",
            scene: props.scene!,
          }),
        ),
      )
    // Keep an incompatible recovery separate before new edits replace the draft.
    if (mode === "saved" && local && !compatible) setAsideDraft(key)
    return {
      scene: (compatible && local?.scene) || props.scene || EMPTY_SCENE,
      title: (compatible && local?.title) || props.title || "Untitled sketch",
      recovered: mode === "saved" && compatible ? local : null,
      olderCopies:
        mode === "saved" && !readOnly
          ? readOlderCopies(key, props.version).filter(
              (copy) => !compatible || copy.name !== key,
            )
          : [],
    }
  })
  const [initialData] = useState(() => ({
    ...restore(initial.scene as ExcalidrawInitialDataState, null, null),
    scrollToContent: true,
  }))
  const [isAsOpened] = useState(() =>
    readOnly || mode === "shared"
      ? null
      : rememberOpenedScene(
          // Excalidraw does the same to the initial data.
          restore(initialData, null, null, { repairBindings: true }),
        ),
  )
  const [title, setTitle] = useState(initial.title)
  const [status, setStatus] = useState<Status>(
    initial.recovered ? "unsaved" : "saved",
  )
  const [message, setMessage] = useState("")
  const [shareOpen, setShareOpen] = useState(false)
  const [guestNotice, setGuestNotice] = useState(mode === "guest")
  const [olderCopies, setOlderCopies] = useState(initial.olderCopies)
  const olderCopy = olderCopies[0]
  const [exporting, setExporting] = useState(false)
  const canvas = useRef<ExcalidrawImperativeAPI | null>(null)
  const latestTitle = useRef(initial.title)
  const liveScene = useRef<{
    elements: readonly OrderedExcalidrawElement[]
    appState: AppState
    files: BinaryFiles
  } | null>(null)
  const latestSceneJson = useRef<string | null>(null)
  const lastFingerprint = useRef<string | null>(null)
  const lastSerializedFingerprint = useRef<string | null>(null)
  const sceneEdited = useRef(Boolean(initial.recovered))
  const sceneDirty = useRef(false)
  const recoveryPending = useRef(false)
  const storedDraft = useRef<{ name: string; raw: string | null }>({
    name: key,
    raw: initial.recovered?.raw ?? null,
  })
  /** Sent, or about to be, without knowing whether it arrived. Newest first. */
  const unconfirmed = useRef<Sent[]>(
    initial.recovered ? [initial.recovered] : [],
  )
  const refused = useRef(false)
  const storageFailed = useRef(false)
  const persistedRecoveryRevision = useRef(initial.recovered ? 1 : 0)
  const currentVersion = useRef(props.version ?? 1)
  const revision = useRef(initial.recovered ? 1 : 0)
  const savedRevision = useRef(0)
  /** What is newer than this was edited here, not recovered from a copy. */
  const loadedRevision = useRef(initial.recovered ? 1 : 0)
  const saving = useRef<Promise<void> | null>(null)
  const savingRevision = useRef(0)
  const sending = useRef<AbortController | null>(null)
  const sendingSince = useRef(Infinity)
  const blocked = useRef(false)
  const recoveryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const preview = useRef<Promise<void> | null>(null)
  const flush = useRef<() => Promise<void>>(async () => {})
  const flushRecoveryRef = useRef<() => void>(() => {})
  const forgetCachedPages = useRef<() => void>(() => {})
  const mounted = useRef(true)
  const leaving = useRef<Leaving | null>(null)
  const [leaveStep, setLeaveStep] = useState<LeaveStep | null>(null)
  const [leaveKept, setLeaveKept] = useState(false)
  /** Says so at once, because preparing a large drawing freezes the page. */
  const [isLeaving, setIsLeaving] = useState(false)
  /** The last edit that may be left behind unsaved. */
  const releasedRevision = useRef(0)
  /** The last edit that someone chose to leave without saving. */
  const discardedRevision = useRef(0)
  /** Someone was told that saving continues after leaving. */
  const isPromised = useRef(false)
  /** This drawing was opened again, and that editor continues from here. */
  const isTakenOver = useRef(false)
  const leftEditor = useRef<LeftEditor | null>(null)
  const [leftDrawing] = useState<LeftDrawing>(() => ({
    drawingId,
    workspaceId,
    userId,
    isForgotten: false,
  }))
  const earlierEditor = useRef<LeftEditor | null>(null)
  const pressed = useRef<{ target: Element; before: Element | null } | null>(
    null,
  )
  const focusBack = useRef<HTMLElement | null>(null)

  const ensureSceneJson = useCallback((): string => {
    if (
      liveScene.current &&
      (latestSceneJson.current === null ||
        sceneDirty.current ||
        lastFingerprint.current !== lastSerializedFingerprint.current)
    ) {
      const { elements, appState, files } = liveScene.current
      // Excalidraw's "database" serializer intentionally omits image files.
      // Keep the portable local format so uploaded images survive a reload.
      latestSceneJson.current = serializeAsJSON(
        elements,
        appState,
        files,
        "local",
      )
      lastSerializedFingerprint.current = lastFingerprint.current
      sceneDirty.current = false
      return latestSceneJson.current
    }
    if (latestSceneJson.current === null) {
      latestSceneJson.current = json(initial.scene)
    }
    return latestSceneJson.current
  }, [initial.scene])

  const storeRecovery = useCallback(
    (options?: { force?: boolean; title?: string; sceneJson?: string }) => {
      if (recoveryTimer.current) {
        clearTimeout(recoveryTimer.current)
        recoveryTimer.current = null
      }
      if (readOnly || mode === "shared") return
      const force = options?.force ?? false
      if (
        !force &&
        !recoveryPending.current &&
        !sceneDirty.current &&
        (revision.current === savedRevision.current ||
          persistedRecoveryRevision.current === revision.current)
      ) {
        return
      }
      const targetRevision = revision.current
      const sceneJson = options?.sceneJson ?? ensureSceneJson()
      const payload = buildRecoveryPayload({
        sceneJson,
        title: options?.title ?? latestTitle.current,
        version: currentVersion.current,
      })
      try {
        if (mode === "guest") {
          storeLocal(key, payload)
          storedDraft.current = { name: key, raw: payload }
        } else
          storedDraft.current = storeDraft(key, payload, storedDraft.current)
        recoveryPending.current = false
        persistedRecoveryRevision.current = targetRevision
        storageFailed.current = false
      } catch {
        recoveryPending.current = false
        storageFailed.current = true
        if (mode === "guest")
          throw new Error(
            "Browser storage is full or unavailable. Download your drawing to keep it safe.",
          )
      }
    },
    [ensureSceneJson, key, mode, readOnly],
  )

  const storeRecoverySafe = useCallback(() => {
    try {
      storeRecovery()
    } catch (error) {
      if (mounted.current) {
        setStatus("error")
        setMessage((error as Error).message)
      }
    }
  }, [storeRecovery])

  const isUnsaved = useCallback(
    () => revision.current !== savedRevision.current,
    [],
  )
  /** Unsaved, and nobody has decided yet what should happen to it. */
  const mustHold = useCallback(
    () => isUnsaved() && releasedRevision.current !== revision.current,
    [isUnsaved],
  )

  /** Whether the latest edit is in this browser and will be offered again. */
  const isKeptLocally = useCallback(
    () =>
      persistedRecoveryRevision.current === revision.current &&
      isStored(storedDraft.current) &&
      // Someone who can't edit the drawing any more isn't offered a copy.
      !refused.current,
    [],
  )

  /** Leaves. A save that is still running continues. */
  const finishLeaving = useCallback((releasing: number) => {
    const { go } = leaving.current ?? {}
    leaving.current = null
    focusBack.current = null
    releasedRevision.current = releasing
    setLeaveStep(null)
    setIsLeaving(false)
    go?.()
  }, [])
  const isDiscarded = useCallback(
    () => isUnsaved() && discardedRevision.current === revision.current,
    [isUnsaved],
  )

  /** Tells someone who has left already, or is about to. */
  const tellNotSaved = useCallback(
    (title: string, isStillSaving = false) => {
      if (leftDrawing.isForgotten) return
      rememberLeft(leftDrawing)
      const options = { id: leftMessage(drawingId), duration: 10000 }
      if (!isKeptLocally())
        toast.error(`Your last change to “${title}” was not saved.`, {
          ...options,
          duration: Infinity,
        })
      else if (isStillSaving)
        toast.info(
          `“${title}” is still being saved. A copy is kept in this browser until that is done.`,
          options,
        )
      else
        toast.info(
          `“${title}” is not saved yet. A copy is kept in this browser. You can continue with it when you open this drawing here again.`,
          options,
        )
    },
    [drawingId, isKeptLocally, leftDrawing],
  )
  /** Closed, and somebody else may be signed in by now. */
  const mustStop = useCallback(
    () => !mounted.current && leftDrawing.isForgotten,
    [leftDrawing],
  )

  /**
   * Sends a save. If the server already has exactly this, or an earlier one
   * that we never heard back about, that is not somebody else's change.
   */
  const send = useCallback(
    async (sceneJson: string, title: string, thumbnail: string | null) => {
      const controller = new AbortController()
      sending.current = controller
      sendingSince.current = Date.now()
      const { signal } = controller
      const earlier = unconfirmed.current.filter(
        (copy) => copy.title !== title || copy.scene !== sceneJson,
      )
      const patch = () => {
        unconfirmed.current = [{ title, scene: sceneJson }, ...earlier].slice(
          0,
          5,
        )
        return api<{ version: number }>(`/drawings/${drawingId}`, {
          method: "PATCH",
          signal,
          body: buildSavePayload({
            sceneJson,
            title,
            version: currentVersion.current,
            thumbnail,
          }),
        })
      }
      try {
        return await patch()
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 409 || mustStop())
          throw error
        const server = await api<DrawingDocument>(`/drawings/${drawingId}`, {
          signal,
        }).catch(() => null)
        if (!server) throw error
        const isOurs = (copy: Sent) => isSameDrawing(server, parseSent(copy))
        if (isOurs({ title, scene: sceneJson })) return server
        const isExpected =
          earlier.some(isOurs) ||
          readDiscarded(server.id).includes(fingerprintDrawing(server))
        if (isTakenOver.current || !isExpected) throw error
        currentVersion.current = server.version
        // Nothing new is sent any more, but the copy can continue from here.
        if (!mounted.current) {
          storeRecovery({ force: true })
          throw new Error("The editor is closed.")
        }
        return await patch()
      } finally {
        sending.current = null
        sendingSince.current = Infinity
      }
    },
    [drawingId, mustStop, storeRecovery],
  )

  const runSave = useCallback(async () => {
    if (readOnly || mode === "shared" || isTakenOver.current) return
    if (blocked.current || !isUnsaved() || isDiscarded()) {
      if (recoveryPending.current || sceneDirty.current) {
        storeRecoverySafe()
      }
      return
    }
    if (recoveryTimer.current) {
      clearTimeout(recoveryTimer.current)
      recoveryTimer.current = null
    }
    if (timer.current) {
      clearTimeout(timer.current)
      timer.current = null
    }
    const capturedRevision = revision.current
    savingRevision.current = capturedRevision
    const titleSnapshot = latestTitle.current.trim()
      ? latestTitle.current
      : "Untitled drawing"
    if (mounted.current) setStatus("saving")
    try {
      const sceneJson = ensureSceneJson()
      if (mode === "guest") {
        if (
          recoveryPending.current ||
          persistedRecoveryRevision.current !== capturedRevision ||
          titleSnapshot !== latestTitle.current
        ) {
          storeRecovery({ force: true, title: titleSnapshot, sceneJson })
        }
      } else {
        if (
          recoveryPending.current ||
          persistedRecoveryRevision.current !== capturedRevision
        ) {
          storeRecovery({ force: true, title: titleSnapshot, sceneJson })
        }
        // A failed preview must not prevent saving the actual drawing.
        const drawn = liveScene.current
        const thumbnail = await renderPreview(
          mounted.current || !drawn
            ? canvas.current
            : {
                getSceneElements: () => getNonDeletedElements(drawn.elements),
                getAppState: () => drawn.appState,
                getFiles: () => drawn.files,
              },
        )
        if (isTakenOver.current || isDiscarded() || mustStop()) return
        const result = await send(sceneJson, titleSnapshot, thumbnail)
        currentVersion.current = result.version
        refused.current = false
        if (!mounted.current) forgetCachedPages.current()
        if (isTakenOver.current) return
        unconfirmed.current = []
        if (drawingId) storeDiscarded(drawingId, [])
      }
      savedRevision.current = capturedRevision
      if (revision.current === capturedRevision) {
        if (mode === "saved") dismissCopy(storedDraft.current)
        if (drawingId && leftEditors.get(drawingId) === leftEditor.current)
          leftEditors.delete(drawingId)
        if (mounted.current) {
          setStatus("saved")
          setMessage("")
          if (leaving.current?.hasAsked) finishLeaving(capturedRevision)
        }
      } else {
        storeRecovery({ force: true })
        if (mounted.current) setStatus("unsaved")
      }
      if (!mounted.current && isUnsaved() && !isDiscarded())
        tellNotSaved(latestTitle.current)
      // What this editor said is no longer true. What an earlier one said stays
      // until an edit made since then is saved.
      else if (
        isPromised.current ||
        !mounted.current ||
        capturedRevision > loadedRevision.current
      )
        toast.dismiss(leftMessage(drawingId))
    } catch (error) {
      if (isTakenOver.current) return
      const conflict = error instanceof ApiError && error.status === 409
      if (conflict) {
        blocked.current = true
        // The next save from another tab would clear the shared draft.
        storedDraft.current = setAsideDraft(key, storedDraft.current.raw)
      }
      refused.current =
        error instanceof ApiError && [403, 404].includes(error.status)
      // Someone who is leaving without it has seen this already.
      if (mounted.current && mustHold()) {
        setStatus(conflict ? "conflict" : "error")
        setMessage(
          error instanceof ApiError || mode === "guest"
            ? (error as Error).message
            : "Drawspace could not be reached. Check your connection.",
        )
      }
      if (
        !isDiscarded() &&
        (isPromised.current ||
          (!mounted.current && mustHold() && !isKeptLocally()))
      )
        tellNotSaved(titleSnapshot)
    } finally {
      if (
        mounted.current &&
        !blocked.current &&
        mustHold() &&
        mode === "saved"
      ) {
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(() => void flush.current(), 5000)
      }
    }
  }, [
    drawingId,
    ensureSceneJson,
    finishLeaving,
    isDiscarded,
    isKeptLocally,
    isUnsaved,
    key,
    mustHold,
    mustStop,
    mode,
    readOnly,
    send,
    storeRecovery,
    storeRecoverySafe,
    tellNotSaved,
  ])

  /** Saves the latest edit, unless a save is already running. */
  const save = useCallback(() => {
    if (saving.current) {
      if (recoveryPending.current || sceneDirty.current) storeRecoverySafe()
      return saving.current
    }
    saving.current = runSave().finally(() => {
      saving.current = null
    })
    return saving.current
  }, [runSave, storeRecoverySafe])

  /**
   * Also saves edits made during a save. Stops when one fails. Once the editor
   * is closed, the running save may finish, but no other one starts.
   */
  const saveEverything = useCallback(async () => {
    await saving.current
    while (mounted.current && isUnsaved()) {
      const before = savedRevision.current
      await save()
      if (savedRevision.current === before) return
    }
  }, [isUnsaved, save])

  /** Adds a missing preview without counting as an edit. Runs once at most. */
  const savePreview = useCallback(async () => {
    // Saving an edit already includes a preview.
    const unedited = () => revision.current === 0
    if (mode !== "saved" || readOnly || hasPreview || !unedited()) return
    preview.current ??= (async () => {
      const thumbnail = await renderPreview(canvas.current)
      if (!thumbnail || !unedited()) return
      try {
        await api(`/drawings/${drawingId}/preview`, {
          method: "POST",
          body: json({ version: currentVersion.current, thumbnail }),
        })
      } catch {
        /* The next visit tries again. */
      }
    })()
    await preview.current
  }, [drawingId, hasPreview, mode, readOnly])

  useEffect(() => {
    flush.current = save
    flushRecoveryRef.current = storeRecoverySafe
    // Without this, the browser's Back button would show this drawing the way
    // it was before the edits saved here.
    forgetCachedPages.current = () => {
      if (currentVersion.current !== (props.version ?? 1)) router.refresh()
    }
  }, [props.version, router, save, storeRecoverySafe])
  useEffect(() => {
    mounted.current = true
    // This continues with what an earlier editor has not finished saving.
    const left = drawingId ? leftEditors.get(drawingId) : undefined
    if (drawingId && left && left.draft() === initial.recovered?.raw) {
      leftEditors.delete(drawingId)
      left.takeOver()
      unconfirmed.current = [...unconfirmed.current, ...left.sent()]
      earlierEditor.current = left
      toast.dismiss(`left:${drawingId}`)
    }
    isTakenOver.current = false
    if (initial.recovered) {
      toast.info("Recovered your unsaved changes from this browser")
      timer.current = setTimeout(() => void flush.current(), 1500)
    }
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!mustHold()) return
      // Browsers close a tab without asking if this takes too long, and Safari
      // only waits for 50 ms. So nothing slow may happen before the answer.
      if (mode === "guest" && !storageFailed.current) flushRecoveryRef.current()
      if (mode === "guest" && isKeptLocally()) return
      event.preventDefault()
      event.returnValue = ""
      // Whoever stays has it saved sooner.
      setTimeout(() => void flush.current(), 0)
    }
    const pageHide = () => flushRecoveryRef.current()
    const visibility = () => {
      if (document.visibilityState === "hidden") {
        flushRecoveryRef.current()
        void flush.current()
      }
    }
    window.addEventListener("beforeunload", beforeUnload)
    window.addEventListener("pagehide", pageHide)
    document.addEventListener("visibilitychange", visibility)
    return () => {
      mounted.current = false
      if (recoveryTimer.current) {
        clearTimeout(recoveryTimer.current)
        recoveryTimer.current = null
      }
      if (timer.current) {
        clearTimeout(timer.current)
        timer.current = null
      }
      if (previewTimer.current) {
        clearTimeout(previewTimer.current)
        previewTimer.current = null
      }
      flushRecoveryRef.current()
      forgetCachedPages.current()
      if (drawingId && saving.current && !isDiscarded()) {
        leftEditor.current = {
          draft: () =>
            isKeptLocally() && !leftDrawing.isForgotten
              ? storedDraft.current.raw
              : null,
          sent: () => unconfirmed.current,
          takeOver: () => {
            isTakenOver.current = true
          },
          abort: () => sending.current?.abort(),
        }
        leftEditors.set(drawingId, leftEditor.current)
        rememberLeft(leftDrawing)
        // Only that save still goes on, so a later edit is lost without a copy.
        if (savingRevision.current !== revision.current && !isKeptLocally())
          tellNotSaved(latestTitle.current)
      }
      window.removeEventListener("beforeunload", beforeUnload)
      window.removeEventListener("pagehide", pageHide)
      document.removeEventListener("visibilitychange", visibility)
    }
  }, [
    drawingId,
    initial.recovered,
    isDiscarded,
    isKeptLocally,
    leftDrawing,
    mode,
    mustHold,
    tellNotSaved,
  ])
  // Leaving normally saves first. This catches an edit made in the last moment,
  // before Excalidraw is gone and with it what the preview is made from.
  useLayoutEffect(
    () => () => {
      if (revision.current > releasedRevision.current) void flush.current()
    },
    [],
  )

  function dirty() {
    revision.current += 1
    recoveryPending.current = true
    if (!blocked.current) setStatus("unsaved")
    if (recoveryTimer.current) clearTimeout(recoveryTimer.current)
    recoveryTimer.current = setTimeout(
      () => flushRecoveryRef.current(),
      RECOVERY_DEBOUNCE_MS,
    )
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => void flush.current(), AUTOSAVE_DEBOUNCE_MS)
  }
  function changed(
    elements: readonly OrderedExcalidrawElement[],
    appState: AppState,
    files: BinaryFiles,
  ) {
    // If Excalidraw's own copy of the theme ever differs, the page wins.
    const pageTheme = getResolvedTheme()
    if (appState.theme !== pageTheme)
      canvas.current?.updateScene({ appState: { theme: pageTheme } })
    if (readOnly || mode === "shared") return
    const fingerprint = computeSceneFingerprint({
      elements,
      appState,
      files,
      sceneVersion: getSceneVersion(elements),
    })
    if (fingerprint === lastFingerprint.current) return
    const isLoading = lastFingerprint.current === null
    lastFingerprint.current = fingerprint
    liveScene.current = { elements, appState, files }
    if (!sceneEdited.current && isAsOpened?.(liveScene.current)) {
      previewTimer.current ??= setTimeout(
        () => void savePreview(),
        AUTOSAVE_DEBOUNCE_MS,
      )
      return
    }
    sceneEdited.current = true
    sceneDirty.current = true
    dirty()
    if (isLoading && initial.recovered)
      loadedRevision.current = revision.current
  }
  function updateTitle(value: string) {
    setTitle(value)
    latestTitle.current = value
    dirty()
  }
  async function exportDrawing(format: "excalidraw" | "png" | "svg") {
    const editor = canvas.current
    if (!editor) return
    setExporting(true)
    try {
      const name =
        (latestTitle.current || "drawing")
          .replace(/[^a-z0-9 _-]/gi, "")
          .slice(0, 100) || "drawing"
      if (format === "excalidraw")
        downloadBlob(
          new Blob(
            [
              serializeAsJSON(
                editor.getSceneElementsIncludingDeleted(),
                editor.getAppState(),
                editor.getFiles(),
                "local",
              ),
            ],
            { type: "application/json" },
          ),
          `${name}.excalidraw`,
        )
      else if (!editor.getSceneElements().length)
        toast.info("Add something to your canvas first")
      else if (format === "png")
        downloadBlob(
          await exportToBlob({
            elements: editor.getSceneElements(),
            appState: { ...editor.getAppState(), exportBackground: true },
            files: editor.getFiles(),
            maxWidthOrHeight: 4096,
          }),
          `${name}.png`,
        )
      else {
        const svg = await exportToSvg({
          elements: editor.getSceneElements(),
          appState: editor.getAppState(),
          files: editor.getFiles(),
          renderEmbeddables: false,
        })
        downloadBlob(
          new Blob([svg.outerHTML], { type: "image/svg+xml" }),
          `${name}.svg`,
        )
      }
    } catch (error) {
      toast.error(`Could not export: ${(error as Error).message}`)
    } finally {
      setExporting(false)
    }
  }
  /**
   * Saves before leaving for another page of the app. Only asks if that fails
   * or takes too long and the edit isn't kept in this browser either.
   */
  async function leave(go: () => void, isBackArrow = false) {
    if (leaving.current) {
      leaving.current.go = go
      return
    }
    // Already decided, and on the way out.
    if (isUnsaved() && !mustHold()) return go()
    const request: Leaving = { go }
    leaving.current = request
    const isOver = () => leaving.current !== request
    // Optional, so don't let a slow connection keep anyone here.
    if (isBackArrow) await Promise.race([savePreview(), wait(PREVIEW_WAIT_MS)])
    const startedAt = Date.now()
    if (liveScene.current && estimateSize(liveScene.current) > LARGE_DRAWING) {
      // Otherwise React may only show it after the freeze.
      flushSync(() => setIsLeaving(true))
      // These would freeze the page first. Saving below replaces them.
      if (recoveryTimer.current) clearTimeout(recoveryTimer.current)
      if (timer.current) clearTimeout(timer.current)
      await nextPaint()
      if (isOver()) return
    }
    let isDone = false
    const attempt = saveEverything().then(() => {
      isDone = true
    })
    let mustAsk = isBackArrow && mode === "saved"
    let noticedAt = 0
    let sentAt = Infinity
    while (!isDone) {
      await Promise.race([attempt, wait(50)])
      if (isOver()) return
      sentAt = Math.min(sentAt, Math.max(startedAt, sendingSince.current))
      const waited = Date.now() - Math.min(sentAt, startedAt + LEAVE_PREPARE_MS)
      if (isDone || waited >= LEAVE_WAIT_MS) break
      if (noticedAt || waited < LEAVE_NOTICE_MS) continue
      storeRecoverySafe()
      // Whoever is told that this waits until it is saved can rely on it.
      mustAsk ||= !isKeptLocally()
      noticedAt = Date.now()
      setLeaveStep(mustAsk ? "saving" : "shortly")
    }
    if (isUnsaved()) {
      storeRecoverySafe()
      setLeaveKept(isKeptLocally())
      if (mustAsk || !isKeptLocally()) {
        if (!isDone) {
          noticedAt ||= Date.now()
          setLeaveStep("slow")
          await attempt
          if (isOver()) return
        }
        if (isUnsaved()) {
          setLeaveKept(isKeptLocally())
          setLeaveStep("failed")
          setIsLeaving(false)
          request.hasAsked = true
          return
        }
      }
    }
    const releasing = revision.current
    if (noticedAt) {
      await wait(noticedAt + LEAVE_NOTICE_MIN_MS - Date.now())
      if (isOver()) return
      if (savedRevision.current < releasing) {
        isPromised.current = Boolean(saving.current)
        tellNotSaved(latestTitle.current, isPromised.current)
      }
    }
    finishLeaving(releasing)
  }
  function leaveWithoutSaving() {
    discardedRevision.current = revision.current
    // It may have arrived already, but nothing more is sent.
    if (drawingId)
      storeDiscarded(drawingId, [
        ...readDiscarded(drawingId),
        ...unconfirmed.current.map((sent) =>
          fingerprintDrawing(parseSent(sent)),
        ),
      ])
    sending.current?.abort()
    earlierEditor.current?.abort()
    finishLeaving(revision.current)
  }
  function stay() {
    leaving.current = null
    setLeaveStep(null)
    setIsLeaving(false)
  }
  /** Where the keyboard was, before a click on the way out moved it. */
  function rememberFocus() {
    const active = document.activeElement
    const control = pressed.current?.target.closest("a, button")
    const before =
      control && (active === control || active === document.body)
        ? pressed.current?.before
        : active
    focusBack.current =
      before instanceof HTMLElement && before !== document.body
        ? before
        : findCanvas()
  }
  function returnFocus() {
    const target = focusBack.current
    if (target) (target.isConnected ? target : findCanvas())?.focus()
  }
  function goBack() {
    void leave(() => {
      router.push(mode === "saved" ? `/app?w=${workspaceId}` : "/")
      router.refresh()
    }, true)
  }
  /** Every link in the editor that opens another page of the app here. */
  function followLink(event: MouseEvent) {
    const link = (event.target as Element).closest("a")
    if (
      !link ||
      link.origin !== window.location.origin ||
      link.target === "_blank" ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey ||
      !isUnsaved()
    )
      return
    event.preventDefault()
    event.stopPropagation()
    void leave(() => router.push(link.pathname + link.search + link.hash))
  }
  const shownStatus = isLeaving ? "saving" : status
  useAnnounceAccount(userId)
  useHistoryGuard(mustHold, (go) => void leave(go))

  return (
    <div
      className="h-dvh overflow-hidden bg-background"
      onClickCapture={followLink}
      onPointerDownCapture={(event) => {
        pressed.current = {
          target: event.target as Element,
          before: document.activeElement,
        }
      }}
      onKeyDownCapture={() => {
        pressed.current = null
      }}
    >
      <header className="relative flex min-h-[65px] flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b px-3 py-1 sm:px-5">
        {isLeaving && (
          <div className="absolute inset-x-0 -bottom-px h-0.5 animate-pulse bg-primary" />
        )}
        <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-4">
          <Button
            variant="ghost"
            size="icon"
            onClick={goBack}
            aria-label="Back to drawings"
          >
            <ArrowLeft />
          </Button>
          <Logo
            compact
            className="hidden sm:inline-flex"
            href={mode === "saved" ? "/app" : "/"}
          />
          <span className="hidden h-6 w-px bg-border sm:block" />
          <div className="min-w-0 flex-1">
            {readOnly || mode === "shared" ? (
              <h1 className="max-w-60 truncate text-sm font-medium">{title}</h1>
            ) : (
              <Input
                aria-label="Drawing title"
                value={title}
                onChange={(event) => updateTitle(event.target.value)}
                onBlur={() => {
                  if (!title.trim()) updateTitle("Untitled drawing")
                }}
                maxLength={160}
                className="h-7 w-full max-w-35 min-w-24 border-transparent bg-transparent px-1 text-sm font-medium text-ellipsis shadow-none hover:border-input focus:border-input sm:max-w-60"
              />
            )}
            <p className="hidden px-1 text-[10px] text-muted-foreground sm:block">
              {mode === "guest"
                ? "Your private, browser-only canvas"
                : mode === "shared"
                  ? "Shared drawing · read only"
                  : workspaceName}
            </p>
          </div>
        </div>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2 sm:gap-3">
          {readOnly || mode === "shared" ? (
            <Badge>
              <Eye className="size-3" />
              View only
            </Badge>
          ) : (
            <span
              role="status"
              className="flex shrink-0 items-center gap-1.5 text-[11px] whitespace-nowrap text-muted-foreground"
            >
              {shownStatus === "saving" ? (
                <Loader2 className="size-4 animate-spin sm:size-3" />
              ) : shownStatus === "saved" ? (
                mode === "guest" ? (
                  <HardDrive className="size-4 sm:size-3" />
                ) : (
                  <Cloud className="size-4 sm:size-3" />
                )
              ) : shownStatus === "error" || shownStatus === "conflict" ? (
                <TriangleAlert className="size-4 text-destructive sm:size-3" />
              ) : (
                <>
                  <CloudUpload className="size-4 sm:hidden" />
                  <span className="hidden size-1.5 rounded-full bg-amber-400 sm:block" />
                </>
              )}
              {/* On a phone there is only room for the icon. */}
              <span className="max-sm:sr-only">
                {shownStatus === "saved"
                  ? mode === "guest"
                    ? "Saved in browser"
                    : "All changes saved"
                  : shownStatus === "saving"
                    ? "Saving…"
                    : shownStatus === "unsaved"
                      ? "Unsaved changes"
                      : "Not saved"}
              </span>
            </span>
          )}
          {/* On a phone the shared header is full; the canvas menu has it too. */}
          <ThemeMenu
            className={cn(
              "size-8 text-muted-foreground",
              mode === "shared" && "hidden sm:inline-flex",
            )}
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                disabled={exporting}
                aria-label="Export drawing"
              >
                {exporting ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <Download />
                )}
                <span className="hidden sm:inline">Export</span>
                <ChevronDown className="hidden size-3 sm:block" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => exportDrawing("excalidraw")}>
                Excalidraw file (.excalidraw)
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => exportDrawing("png")}>
                Image (.png)
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => exportDrawing("svg")}>
                Vector (.svg)
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {mode === "saved" && !readOnly && (
            <Button
              size="sm"
              onClick={async () => {
                await save()
                if (revision.current === savedRevision.current)
                  setShareOpen(true)
                else toast.error("Save your drawing before sharing it.")
              }}
            >
              <Share2 />
              <span className="max-[23.4rem]:sr-only">Share</span>
            </Button>
          )}
          {mode === "guest" && (
            <Button size="sm" asChild>
              <Link href="/signup">
                <LogIn />
                <span className="max-sm:sr-only">Create account</span>
              </Link>
            </Button>
          )}
          {mode === "shared" && (
            <Button size="sm" asChild>
              <Link href="/guest">Make your own</Link>
            </Button>
          )}
        </div>
      </header>
      <div className="canvas-shell relative">
        <Excalidraw
          excalidrawAPI={(api) => {
            canvas.current = api
            // Excalidraw adds its own actions after this callback returns.
            queueMicrotask(() => api.registerAction(toggleThemeAction))
          }}
          initialData={initialData}
          onChange={changed}
          viewModeEnabled={readOnly || mode === "shared"}
          name={title}
          aiEnabled={false}
          validateEmbeddable={false}
          theme={theme}
          UIOptions={{
            canvasActions: { saveToActiveFile: false, toggleTheme: true },
          }}
        >
          {/* Excalidraw's default menu, with its theme item bound to ours. */}
          <MainMenu>
            <MainMenu.DefaultItems.LoadScene />
            <MainMenu.DefaultItems.Export />
            <MainMenu.DefaultItems.SaveAsImage />
            <MainMenu.DefaultItems.SearchMenu />
            <MainMenu.DefaultItems.Help />
            <MainMenu.DefaultItems.ClearCanvas />
            <MainMenu.Separator />
            <MainMenu.Group title="Excalidraw links">
              <MainMenu.DefaultItems.Socials />
            </MainMenu.Group>
            <MainMenu.Separator />
            <MainMenu.DefaultItems.ToggleTheme
              allowSystemTheme
              theme={themePreference}
              onSelect={setThemePreference}
            />
            <MainMenu.DefaultItems.ChangeCanvasBackground />
          </MainMenu>
        </Excalidraw>
        {guestNotice && (
          <div className="absolute bottom-5 left-1/2 z-10 flex w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 items-center gap-3 rounded-xl border bg-card/95 p-3 shadow-lg backdrop-blur">
            <HardDrive className="size-5 shrink-0 text-primary" />
            <div className="flex-1">
              <p className="text-xs font-medium">
                A little space, just for you
              </p>
              <p className="mt-1 text-[10px] leading-4 text-muted-foreground">
                Saved in this browser only. Export to keep a backup. Clearing
                browser data removes this drawing.
              </p>
            </div>
            <button
              onClick={() => setGuestNotice(false)}
              className="rounded p-1 hover:bg-accent"
              aria-label="Dismiss guest notice"
            >
              <X className="size-4 text-muted-foreground" />
            </button>
          </div>
        )}
        {(status === "error" || status === "conflict") && (
          <div
            role="alert"
            className="absolute bottom-5 left-1/2 z-20 w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 rounded-xl border border-danger-border bg-card p-4 shadow-lg"
          >
            <div className="flex items-start gap-3">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
              <div className="flex-1">
                <p className="text-xs font-semibold">
                  {status === "conflict"
                    ? "Another version was saved"
                    : "Your changes are not saved"}
                </p>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  {message}
                </p>
                <div className="mt-3 flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => exportDrawing("excalidraw")}
                  >
                    <Download />
                    Export backup
                  </Button>
                  {status === "conflict" ? (
                    <Button
                      size="sm"
                      onClick={() => {
                        if (
                          window.confirm(
                            "Make sure you exported your changes. Reload the server version?",
                          )
                        )
                          window.location.reload()
                      }}
                    >
                      Reload drawing
                    </Button>
                  ) : (
                    <Button size="sm" onClick={() => void save()}>
                      Retry save
                    </Button>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
        {olderCopy && (
          <div className="absolute bottom-5 left-1/2 z-20 w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 rounded-xl border bg-card p-4 shadow-lg">
            <p className="text-xs font-medium">
              An older unsaved local copy is available
              {olderCopies.length > 1 && ` (1 of ${olderCopies.length})`}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              The server has a newer version. Download the local copy before
              dismissing this notice.
            </p>
            <div className="mt-3 flex gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  downloadBlob(
                    new Blob(
                      [
                        json({
                          type: "excalidraw",
                          version: 2,
                          source: "drawspace",
                          ...olderCopy.scene,
                        }),
                      ],
                      { type: "application/json" },
                    ),
                    "recovered-drawing.excalidraw",
                  )
                }
              >
                <Download />
                Download local copy
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  dismissCopy(olderCopy)
                  setOlderCopies(olderCopies.slice(1))
                }}
              >
                Dismiss
              </Button>
            </div>
          </div>
        )}
      </div>
      <LeaveDialog
        step={leaveStep}
        reason={message}
        keptLocally={leaveKept}
        exporting={exporting}
        onExport={() => void exportDrawing("excalidraw")}
        onStay={stay}
        onLeave={leaveWithoutSaving}
        onOpenFocus={rememberFocus}
        onCloseFocus={returnFocus}
      />
      {drawingId && workspaceId && (
        <ShareDialog
          open={shareOpen}
          onOpenChange={setShareOpen}
          drawingId={drawingId}
          workspaceId={workspaceId}
        />
      )}
    </div>
  )
}
