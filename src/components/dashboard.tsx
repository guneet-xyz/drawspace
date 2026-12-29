"use client"

/* eslint-disable @next/next/no-img-element -- authenticated binary thumbnails are served via /api/drawings/[id]/thumbnail */
import {
  ArrowDownWideNarrow,
  ArrowUpRight,
  Copy,
  FilePlus2,
  FolderOpen,
  LayoutGrid,
  List,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Star,
  Trash2,
  Users,
} from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"

import { ConfirmDialog } from "@/components/confirm-dialog"
import { GuestImport } from "@/components/guest-import"
import { IdeaPreview } from "@/components/idea-preview"
import { NewDrawingDialog } from "@/components/new-drawing-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { WorkspaceDialog } from "@/components/workspace-dialog"
import { api, json } from "@/lib/api-client"
import { forgetLeft } from "@/lib/left-drawings"
import { canEdit } from "@/lib/permissions"
import type {
  Drawing,
  DrawingsPage,
  DrawingsSort,
  User,
  Workspace,
} from "@/lib/types"
import { cn, relativeTime } from "@/lib/utils"

function buildDrawingsUrl(
  workspaceId: string,
  params: {
    limit: number
    offset: number
    favorites: boolean
    search: string
    sort: DrawingsSort
  },
) {
  const qs = new URLSearchParams()
  qs.set("limit", String(params.limit))
  qs.set("offset", String(params.offset))
  if (params.favorites) qs.set("favorites", "true")
  if (params.search.trim()) qs.set("search", params.search.trim())
  qs.set("sort", params.sort)
  return `/workspaces/${workspaceId}/drawings?${qs.toString()}`
}

export function Dashboard({
  user,
  workspace,
  initialPage,
  favorites,
}: {
  user: User
  workspace?: Workspace
  initialPage: DrawingsPage
  favorites: boolean
}) {
  const router = useRouter()
  const [pageOverride, setPageOverride] = useState<{
    base: DrawingsPage
    page: DrawingsPage
  } | null>(null)
  const [search, setSearch] = useState("")
  const [activeSearch, setActiveSearch] = useState("")
  const [view, setView] = useState<"grid" | "list">("grid")
  const [sort, setSort] = useState<DrawingsSort>("recent")
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [failedThumbnails, setFailedThumbnails] = useState<
    Record<string, true>
  >({})
  const [newOpen, setNewOpen] = useState(false)
  const [workspaceOpen, setWorkspaceOpen] = useState(false)
  const [deleting, setDeleting] = useState<Drawing | null>(null)
  const [renaming, setRenaming] = useState<Drawing | null>(null)
  const [busy, setBusy] = useState(false)

  const workspaceId = workspace?.id
  const editable = workspace && canEdit(workspace.role)
  const isDefaultQuery = activeSearch === "" && sort === "recent"
  const currentPage =
    pageOverride && (!isDefaultQuery || pageOverride.base === initialPage)
      ? pageOverride.page
      : initialPage
  const { drawings, total, hasMore } = currentPage

  const requestIdRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const searchTimerRef = useRef<number | null>(null)
  const activeSearchRef = useRef("")
  const requestedSearchRef = useRef("")
  const sortRef = useRef<DrawingsSort>("recent")

  useEffect(() => {
    return () => {
      if (searchTimerRef.current !== null) {
        window.clearTimeout(searchTimerRef.current)
      }
      abortRef.current?.abort()
    }
  }, [])

  function updatePage(updater: (prev: DrawingsPage) => DrawingsPage) {
    setPageOverride((prev) => {
      const defaultQuery =
        activeSearchRef.current === "" && sortRef.current === "recent"
      const basePage =
        prev && (!defaultQuery || prev.base === initialPage)
          ? prev.page
          : initialPage
      return { base: initialPage, page: updater(basePage) }
    })
  }

  async function fetchFirstPage(next: {
    search: string
    sort: DrawingsSort
    limit?: number
  }) {
    if (!workspaceId) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const requestId = ++requestIdRef.current
    const normalizedSearch = next.search.trim()
    requestedSearchRef.current = normalizedSearch
    setLoadingMore(false)
    setLoading(true)
    try {
      const page = await api<DrawingsPage>(
        buildDrawingsUrl(workspaceId, {
          limit: next.limit ?? initialPage.limit,
          offset: 0,
          favorites,
          search: normalizedSearch,
          sort: next.sort,
        }),
        { signal: controller.signal },
      )
      if (requestId === requestIdRef.current) {
        activeSearchRef.current = normalizedSearch
        setActiveSearch(normalizedSearch)
        setPageOverride({ base: initialPage, page })
      }
    } catch (error) {
      if ((error as Error).name !== "AbortError") {
        if (requestId === requestIdRef.current) {
          requestedSearchRef.current = activeSearchRef.current
        }
        toast.error((error as Error).message)
      }
    } finally {
      if (requestId === requestIdRef.current) setLoading(false)
    }
  }

  function handleSearchChange(value: string) {
    setSearch(value)
    if (searchTimerRef.current !== null) {
      window.clearTimeout(searchTimerRef.current)
    }
    const normalized = value.trim()
    searchTimerRef.current = window.setTimeout(() => {
      searchTimerRef.current = null
      if (normalized === requestedSearchRef.current) return
      void fetchFirstPage({ search: normalized, sort: sortRef.current })
    }, 250)
  }

  function handleClearSearch() {
    if (searchTimerRef.current !== null) {
      window.clearTimeout(searchTimerRef.current)
      searchTimerRef.current = null
    }
    setSearch("")
    if (requestedSearchRef.current !== "" || activeSearchRef.current !== "") {
      void fetchFirstPage({ search: "", sort: sortRef.current })
    }
  }

  function handleSortChange(nextSort: DrawingsSort) {
    if (searchTimerRef.current !== null) {
      window.clearTimeout(searchTimerRef.current)
      searchTimerRef.current = null
    }
    const normalizedSearch = search.trim()
    if (
      nextSort === sortRef.current &&
      normalizedSearch === requestedSearchRef.current
    )
      return
    sortRef.current = nextSort
    setSort(nextSort)
    void fetchFirstPage({ search: normalizedSearch, sort: nextSort })
  }

  async function reloadCurrentView(targetCount = drawings.length) {
    await fetchFirstPage({
      search: activeSearchRef.current,
      sort: sortRef.current,
      limit: Math.min(100, Math.max(initialPage.limit, targetCount)),
    })
  }

  async function loadMore() {
    if (!workspaceId || loadingMore || loading || !hasMore) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const requestId = ++requestIdRef.current
    setLoadingMore(true)
    try {
      const page = await api<DrawingsPage>(
        buildDrawingsUrl(workspaceId, {
          limit: initialPage.limit,
          offset: drawings.length,
          favorites,
          search: activeSearchRef.current,
          sort: sortRef.current,
        }),
        { signal: controller.signal },
      )
      if (requestId === requestIdRef.current) {
        updatePage((prev) => {
          const seen = new Set(prev.drawings.map((item) => item.id))
          const next = page.drawings.filter((item) => !seen.has(item.id))
          return {
            ...page,
            offset: 0,
            drawings: [...prev.drawings, ...next],
          }
        })
      }
    } catch (error) {
      if ((error as Error).name !== "AbortError") {
        toast.error((error as Error).message)
      }
    } finally {
      if (requestId === requestIdRef.current) setLoadingMore(false)
    }
  }

  async function favorite(drawing: Drawing) {
    const nextFavorite = !drawing.favorite
    try {
      await api(`/drawings/${drawing.id}/favorite`, {
        method: "POST",
        body: json({ favorite: nextFavorite }),
      })
      if (favorites && !nextFavorite) {
        const nextCount = Math.max(0, drawings.length - 1)
        updatePage((prev) => ({
          ...prev,
          drawings: prev.drawings.filter((item) => item.id !== drawing.id),
          total: Math.max(0, prev.total - 1),
        }))
        if (hasMore) {
          await reloadCurrentView(Math.max(initialPage.limit, nextCount))
        }
      } else {
        updatePage((prev) => ({
          ...prev,
          drawings: prev.drawings.map((item) =>
            item.id === drawing.id ? { ...item, favorite: nextFavorite } : item,
          ),
        }))
      }
    } catch (error) {
      toast.error((error as Error).message)
    }
  }
  async function duplicate(drawing: Drawing) {
    try {
      const copy = await api<{ id: string }>(
        `/drawings/${drawing.id}/duplicate`,
        { method: "POST", body: json({}) },
      )
      toast.success("Drawing duplicated")
      router.push(`/app/drawings/${copy.id}`)
    } catch (error) {
      toast.error((error as Error).message)
    }
  }
  async function rename(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!renaming) return
    setBusy(true)
    const title = String(new FormData(event.currentTarget).get("title") ?? "")
    try {
      const updated = await api<{ version: number; updated_at: string }>(
        `/drawings/${renaming.id}`,
        {
          method: "PATCH",
          body: json({ title, version: renaming.version }),
        },
      )
      updatePage((prev) => ({
        ...prev,
        drawings: prev.drawings.map((item) =>
          item.id === renaming.id
            ? {
                ...item,
                title: title.trim() || item.title,
                version: updated.version,
                updated_at: updated.updated_at,
              }
            : item,
        ),
      }))
      setRenaming(null)
      await reloadCurrentView()
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }
  function hasPreview(drawing: Drawing) {
    return (
      drawing.has_thumbnail &&
      !failedThumbnails[`${drawing.id}:${drawing.version}`]
    )
  }
  function menu(drawing: Drawing) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground"
            aria-label={`Options for ${drawing.title}`}
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => favorite(drawing)}>
            <Star />
            {drawing.favorite ? "Remove from favorites" : "Add to favorites"}
          </DropdownMenuItem>
          {editable && (
            <>
              <DropdownMenuItem onSelect={() => setRenaming(drawing)}>
                <Pencil />
                Rename
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => duplicate(drawing)}>
                <Copy />
                Duplicate
              </DropdownMenuItem>
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onSelect={() => setDeleting(drawing)}
              >
                <Trash2 />
                Delete drawing
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }
  return (
    <main className="mx-auto max-w-7xl px-5 py-8 sm:px-9 sm:py-10">
      {!favorites && editable && workspace && (
        <GuestImport workspaceId={workspace.id} />
      )}
      <div className="mb-8 flex flex-wrap items-center justify-between gap-5">
        <div>
          <p className="mb-2 text-[12px] text-muted-foreground">
            {favorites
              ? "Keep the good ones close"
              : `Hello, ${user.name.split(" ")[0]} ✨`}
          </p>
          <h1 className="text-[27px] font-semibold tracking-[-0.04em]">
            {favorites ? "Your favorites" : "Your ideas live here"}
          </h1>
          <p className="mt-2 text-[13px] text-muted-foreground">
            {favorites
              ? "A little collection of drawings you love."
              : "A sketch, a plan, a spark of something. Make room for it."}
          </p>
        </div>
        {editable && (
          <Button onClick={() => setNewOpen(true)}>
            <Plus />
            New drawing
          </Button>
        )}
      </div>
      {!favorites && editable && (
        <section className="relative mb-9 flex overflow-hidden rounded-2xl border border-tint-border bg-tint-soft p-6 sm:p-7">
          <div className="relative z-10">
            <span className="mb-3 inline-flex items-center gap-1.5 text-[10px] font-semibold tracking-wider text-primary uppercase">
              <Sparkles className="size-3" />A little inspiration
            </span>
            <h2 className="text-lg font-semibold tracking-tight">
              Big ideas start with small scribbles.
            </h2>
            <p className="mt-2 max-w-sm text-xs leading-5 text-tint-foreground">
              Don’t wait for the perfect idea. Start with a shape, a line,
              <br className="hidden sm:block" /> or a thought — and see where it
              takes you.
            </p>
            <button
              onClick={() => setNewOpen(true)}
              className="mt-4 inline-flex items-center gap-1.5 text-xs font-medium text-primary"
            >
              Let’s make something <ArrowUpRight className="size-3.5" />
            </button>
          </div>
          <IdeaPreview className="absolute top-0 right-5 hidden h-full w-[330px] opacity-80 xl:block" />
        </section>
      )}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <FolderOpen className="size-4 text-muted-foreground" />
          <h2 className="text-sm font-semibold">
            {favorites ? "Favorite drawings" : "All drawings"}
          </h2>
          <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
            {total}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative w-40 sm:w-52">
            <Search className="absolute top-2.5 left-3 size-3.5 text-muted-foreground" />
            <Input
              aria-label="Search drawings"
              placeholder="Search drawings..."
              value={search}
              onChange={(event) => handleSearchChange(event.target.value)}
              className="h-9 pl-9 text-xs shadow-none"
            />
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="icon"
                className="size-9"
                aria-label="Sort drawings"
              >
                <ArrowDownWideNarrow className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => handleSortChange("recent")}>
                Recently updated {sort === "recent" && "✓"}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => handleSortChange("name")}>
                Name A–Z {sort === "name" && "✓"}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <div className="flex rounded-lg border p-0.5">
            <Button
              size="icon"
              variant="ghost"
              className={cn(
                "size-7",
                view === "grid" && "bg-muted text-primary",
              )}
              aria-label="Grid view"
              aria-pressed={view === "grid"}
              onClick={() => setView("grid")}
            >
              <LayoutGrid className="size-3.5" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className={cn(
                "size-7",
                view === "list" && "bg-muted text-primary",
              )}
              aria-label="List view"
              aria-pressed={view === "list"}
              onClick={() => setView("list")}
            >
              <List className="size-3.5" />
            </Button>
          </div>
        </div>
      </div>
      {!workspace ? (
        <div className="rounded-2xl border border-dashed py-20 text-center">
          <FolderOpen className="mx-auto mb-4 size-9 text-primary/60" />
          <h2 className="font-medium">Your next chapter starts here</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Create a workspace to give your ideas a home.
          </p>
          <Button className="mt-5" onClick={() => setWorkspaceOpen(true)}>
            <Plus />
            Create workspace
          </Button>
        </div>
      ) : loading && drawings.length === 0 ? (
        <div
          role="status"
          className="flex items-center justify-center gap-2 rounded-2xl border border-dashed bg-well px-6 py-16 text-sm text-muted-foreground"
        >
          <Loader2 className="size-4 animate-spin" />
          Loading drawings...
        </div>
      ) : drawings.length === 0 ? (
        <div className="rounded-2xl border border-dashed bg-well px-6 py-12 text-center">
          <IdeaPreview kind="blank" className="mx-auto h-36 w-60" />
          <h2 className="text-base font-medium">
            {activeSearch
              ? "No drawings found"
              : favorites
                ? "Your favorites are waiting"
                : "A fresh space, full of possibility"}
          </h2>
          <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-muted-foreground">
            {activeSearch
              ? "Try a different search or clear the filter."
              : favorites
                ? "Star any drawing to keep it close. Your favorites will appear here."
                : editable
                  ? "Every great idea starts somewhere. Create your first drawing and make your mark."
                  : "Drawings will appear here when your team creates them."}
          </p>
          {!activeSearch && !favorites && editable && (
            <Button className="mt-5" onClick={() => setNewOpen(true)}>
              <Plus />
              Create your first drawing
            </Button>
          )}
          {activeSearch && (
            <Button
              variant="outline"
              className="mt-5"
              onClick={handleClearSearch}
            >
              Clear search
            </Button>
          )}
        </div>
      ) : (
        <>
          <div
            aria-busy={loading || loadingMore}
            className={cn(
              view === "grid"
                ? "grid gap-5 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4"
                : "overflow-hidden rounded-xl border bg-card",
              loading && "opacity-60 transition-opacity",
            )}
          >
            {drawings.map((drawing) =>
              view === "grid" ? (
                <article
                  key={drawing.id}
                  className="group overflow-hidden rounded-xl border bg-card transition-all hover:border-tint-border-hover hover:shadow-[0_5px_20px_-7px_var(--card-shadow)]"
                >
                  <div className="relative">
                    <Link
                      href={`/app/drawings/${drawing.id}`}
                      className={cn(
                        "block h-44 overflow-hidden border-b bg-well",
                        hasPreview(drawing) && "dark:bg-thumbnail",
                      )}
                      aria-label={`Open ${drawing.title}`}
                    >
                      {hasPreview(drawing) ? (
                        <img
                          src={`/api/drawings/${drawing.id}/thumbnail?v=${drawing.version}`}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          onError={() =>
                            setFailedThumbnails((prev) => ({
                              ...prev,
                              [`${drawing.id}:${drawing.version}`]: true,
                            }))
                          }
                          className="size-full object-contain p-4 transition-transform group-hover:scale-[1.03] dark:mix-blend-multiply"
                        />
                      ) : (
                        <IdeaPreview kind="blank" className="size-full" />
                      )}
                    </Link>
                    <button
                      onClick={() => favorite(drawing)}
                      aria-label={
                        drawing.favorite
                          ? "Remove from favorites"
                          : "Add to favorites"
                      }
                      className={cn(
                        "absolute top-3 right-3 rounded-md border bg-card/90 p-1.5 shadow-xs transition-opacity focus:opacity-100",
                        drawing.favorite
                          ? "text-[#d8a74a]"
                          : "text-muted-foreground opacity-0 group-hover:opacity-100",
                      )}
                    >
                      <Star
                        className={cn(
                          "size-3.5",
                          drawing.favorite && "fill-current",
                        )}
                      />
                    </button>
                  </div>
                  <div className="px-4 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <Link
                        href={`/app/drawings/${drawing.id}`}
                        className="truncate text-[13px] font-medium hover:text-primary"
                      >
                        {drawing.title}
                      </Link>
                      {menu(drawing)}
                    </div>
                    <p className="mt-1 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                      <span>Edited {relativeTime(drawing.updated_at)}</span>
                      <span>·</span>
                      <span className="truncate">
                        {drawing.creator_name ?? "Workspace member"}
                      </span>
                    </p>
                  </div>
                </article>
              ) : (
                <article
                  key={drawing.id}
                  className="flex items-center gap-4 border-b px-4 py-3 last:border-0 hover:bg-muted/50"
                >
                  <Link
                    href={`/app/drawings/${drawing.id}`}
                    className="flex min-w-0 flex-1 items-center gap-4"
                  >
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-secondary">
                      <FilePlus2 className="size-4 text-primary" />
                    </span>
                    <span className="truncate text-sm font-medium">
                      {drawing.title}
                    </span>
                  </Link>
                  <span className="hidden text-xs text-muted-foreground sm:block">
                    {relativeTime(drawing.updated_at)}
                  </span>
                  <button
                    aria-label={
                      drawing.favorite
                        ? "Remove from favorites"
                        : "Add to favorites"
                    }
                    onClick={() => favorite(drawing)}
                    className="rounded p-2"
                  >
                    <Star
                      className={cn(
                        "size-4 text-muted-foreground",
                        drawing.favorite && "fill-[#d8a74a] text-[#d8a74a]",
                      )}
                    />
                  </button>
                  {menu(drawing)}
                </article>
              ),
            )}
          </div>
          {hasMore && (
            <div className="mt-6 flex justify-center">
              <Button
                variant="outline"
                onClick={loadMore}
                disabled={loadingMore || loading}
              >
                {loadingMore && <Loader2 className="animate-spin" />}
                {loadingMore
                  ? "Loading..."
                  : total > drawings.length
                    ? `Load more (${total - drawings.length} remaining)`
                    : "Load more"}
              </Button>
            </div>
          )}
        </>
      )}
      <div className="mt-10 flex flex-wrap items-center justify-between gap-3 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span className="size-1.5 rounded-full bg-[#b5abd7]" />
          Made for a little more imagination.
        </span>
        {workspace && (
          <Link
            href={`/app/workspaces/${workspace.id}/members`}
            className="flex items-center gap-1.5 hover:text-primary"
          >
            <Users className="size-3.5" />
            {workspace.member_count}{" "}
            {workspace.member_count === 1 ? "person" : "people"} in this space{" "}
            <ArrowUpRight className="size-3" />
          </Link>
        )}
      </div>
      {workspace && (
        <NewDrawingDialog
          open={newOpen}
          onOpenChange={setNewOpen}
          workspaceId={workspace.id}
        />
      )}
      <WorkspaceDialog open={workspaceOpen} onOpenChange={setWorkspaceOpen} />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(null)
        }}
        title="Delete this drawing?"
        description={`“${deleting?.title}” and its share links will be permanently deleted. This cannot be undone.`}
        onConfirm={async () => {
          if (deleting) {
            await api(`/drawings/${deleting.id}`, { method: "DELETE" })
            forgetLeft((drawing) => drawing.drawingId === deleting.id)
            const nextCount = Math.max(0, drawings.length - 1)
            updatePage((prev) => ({
              ...prev,
              drawings: prev.drawings.filter((item) => item.id !== deleting.id),
              total: Math.max(0, prev.total - 1),
            }))
            if (hasMore) {
              await reloadCurrentView(Math.max(initialPage.limit, nextCount))
            }
            toast.success("Drawing deleted")
          }
        }}
      />
      <Dialog
        open={!!renaming}
        onOpenChange={(open) => {
          if (!open) setRenaming(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename drawing</DialogTitle>
            <DialogDescription>
              A good name makes your ideas easier to find.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={rename} className="space-y-5">
            <Input
              name="title"
              aria-label="Drawing name"
              defaultValue={renaming?.title}
              required
              maxLength={160}
              autoFocus
            />
            <DialogFooter>
              <Button
                variant="outline"
                type="button"
                onClick={() => setRenaming(null)}
              >
                Cancel
              </Button>
              <Button disabled={busy}>Save name</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </main>
  )
}
