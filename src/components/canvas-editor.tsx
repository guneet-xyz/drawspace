"use client"

import {
  Excalidraw,
  exportToBlob,
  exportToSvg,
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
import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"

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
  RECOVERY_DEBOUNCE_MS,
  rememberOpenedScene,
} from "@/lib/canvas-sync"
import {
  dismissCopy,
  readLocal,
  readOlderCopies,
  setAsideDraft,
  storeCopy,
  storeLocal,
} from "@/lib/local-copies"
import type { Scene } from "@/lib/types"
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
const EMPTY_SCENE: Scene = {
  elements: [],
  appState: { viewBackgroundColor: "#ffffff" },
  files: {},
}

/** Returns null if there is nothing to show or the preview can't be made. */
async function renderPreview(editor: ExcalidrawImperativeAPI | null) {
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
    const local = mode !== "shared" && !readOnly ? readLocal(key) : null
    const compatible = mode === "guest" || local?.version === props.version
    // Keep an incompatible recovery separate before new edits replace the draft.
    if (mode === "saved" && local && !compatible) setAsideDraft(key)
    return {
      scene: (compatible && local?.scene) || props.scene || EMPTY_SCENE,
      title: (compatible && local?.title) || props.title || "Untitled sketch",
      recovered: mode === "saved" && local && compatible,
      olderCopies:
        mode === "saved" && !readOnly
          ? readOlderCopies(key, props.version)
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
    raw: null,
  })
  const persistedRecoveryRevision = useRef(initial.recovered ? 1 : 0)
  const currentVersion = useRef(props.version ?? 1)
  const revision = useRef(initial.recovered ? 1 : 0)
  const savedRevision = useRef(0)
  const saving = useRef(false)
  const blocked = useRef(false)
  const recoveryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const preview = useRef<Promise<void> | null>(null)
  const flush = useRef<() => Promise<void>>(async () => {})
  const flushRecoveryRef = useRef<() => void>(() => {})
  const forgetCachedPages = useRef<() => void>(() => {})
  const mounted = useRef(true)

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
        if (storedDraft.current.name === key) {
          storeLocal(key, payload)
          storedDraft.current = { name: key, raw: payload }
        } else
          storedDraft.current = storeCopy(key, payload, storedDraft.current)
        recoveryPending.current = false
        persistedRecoveryRevision.current = targetRevision
      } catch {
        recoveryPending.current = false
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

  const save = useCallback(async () => {
    if (readOnly || mode === "shared") return
    if (
      saving.current ||
      blocked.current ||
      revision.current === savedRevision.current
    ) {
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
    const titleSnapshot = latestTitle.current.trim()
      ? latestTitle.current
      : "Untitled drawing"
    saving.current = true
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
        const thumbnail = await renderPreview(canvas.current)
        const result = await api<{ version: number }>(
          `/drawings/${drawingId}`,
          {
            method: "PATCH",
            body: buildSavePayload({
              sceneJson,
              title: titleSnapshot,
              version: currentVersion.current,
              thumbnail,
            }),
          },
        )
        currentVersion.current = result.version
        if (!mounted.current) forgetCachedPages.current()
      }
      savedRevision.current = capturedRevision
      if (revision.current === capturedRevision) {
        if (mode === "saved") {
          try {
            localStorage.removeItem(key)
          } catch {
            /* optional recovery storage */
          }
        }
        if (mounted.current) {
          setStatus("saved")
          setMessage("")
        }
      } else {
        storeRecovery({ force: true })
        if (mounted.current) setStatus("unsaved")
      }
    } catch (error) {
      const conflict = error instanceof ApiError && error.status === 409
      if (conflict) {
        blocked.current = true
        // The next save from another tab would clear the shared draft.
        storedDraft.current = setAsideDraft(key, storedDraft.current.raw)
      }
      if (mounted.current) {
        setStatus(conflict ? "conflict" : "error")
        setMessage((error as Error).message)
      }
    } finally {
      saving.current = false
      if (
        mounted.current &&
        !blocked.current &&
        revision.current !== savedRevision.current &&
        mode === "saved"
      ) {
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(() => void flush.current(), 5000)
      }
    }
  }, [
    drawingId,
    ensureSceneJson,
    key,
    mode,
    readOnly,
    storeRecovery,
    storeRecoverySafe,
  ])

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
    if (initial.recovered) {
      toast.info("Recovered your unsaved changes from this browser")
      timer.current = setTimeout(() => void flush.current(), 1500)
    }
    const beforeUnload = (event: BeforeUnloadEvent) => {
      flushRecoveryRef.current()
      if (mode === "saved" && revision.current !== savedRevision.current) {
        event.preventDefault()
        event.returnValue = ""
      }
    }
    const visibility = () => {
      if (document.visibilityState === "hidden") {
        flushRecoveryRef.current()
        void flush.current()
      }
    }
    window.addEventListener("beforeunload", beforeUnload)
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
      window.removeEventListener("beforeunload", beforeUnload)
      document.removeEventListener("visibilitychange", visibility)
    }
  }, [initial.recovered, mode])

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
  async function leave() {
    // Optional, so don't let a slow connection keep anyone here. This comes
    // first, so that an edit made in the meantime is still saved below.
    await Promise.race([
      savePreview(),
      new Promise((resolve) => setTimeout(resolve, PREVIEW_WAIT_MS)),
    ])
    storeRecoverySafe()
    await save()
    if (
      revision.current !== savedRevision.current &&
      mode === "saved" &&
      !window.confirm(
        "Your latest changes are not saved to the server. A local recovery copy may be available, but downloading an export is safest. Leave anyway?",
      )
    )
      return
    router.push(mode === "saved" ? `/app?w=${workspaceId}` : "/")
    router.refresh()
  }

  return (
    <div className="h-dvh overflow-hidden bg-background">
      <header className="flex min-h-[65px] flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b px-3 py-1 sm:px-5">
        <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-4">
          <Button
            variant="ghost"
            size="icon"
            onClick={leave}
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
                className="h-7 w-full max-w-35 min-w-24 border-transparent bg-transparent px-1 text-sm font-medium shadow-none hover:border-input focus:border-input sm:max-w-60"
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
              className="flex items-center gap-1.5 text-[11px] whitespace-nowrap text-muted-foreground"
            >
              {status === "saving" ? (
                <Loader2 className="size-3 animate-spin" />
              ) : status === "saved" ? (
                mode === "guest" ? (
                  <HardDrive className="size-3" />
                ) : (
                  <Cloud className="size-3" />
                )
              ) : status === "error" || status === "conflict" ? (
                <TriangleAlert className="size-3 text-destructive" />
              ) : (
                <span className="size-1.5 rounded-full bg-amber-400" />
              )}
              {status === "saved"
                ? mode === "guest"
                  ? "Saved in browser"
                  : "All changes saved"
                : status === "saving"
                  ? "Saving…"
                  : status === "unsaved"
                    ? "Unsaved changes"
                    : "Not saved"}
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
              Share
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
