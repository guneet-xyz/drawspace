import { AppShell } from "@/components/app-shell"
import { Dashboard } from "@/components/dashboard"
import { requireUser } from "@/lib/auth"
import { DEFAULT_DRAWINGS_LIMIT, getDrawings, getWorkspaces } from "@/lib/data"
import type { DrawingsPage } from "@/lib/types"

export const metadata = { title: "Your drawings" }
export default async function AppPage({
  searchParams,
}: {
  searchParams: Promise<{ w?: string; filter?: string }>
}) {
  const user = await requireUser()
  const params = await searchParams
  const workspaces = await getWorkspaces(user.id)
  const workspace = workspaces.find((w) => w.id === params.w) ?? workspaces[0]
  const favorites = params.filter === "favorites"
  const initialPage: DrawingsPage = workspace
    ? await getDrawings(workspace.id, user.id, {
        favorites,
        limit: DEFAULT_DRAWINGS_LIMIT,
        offset: 0,
        sort: "recent",
      })
    : {
        drawings: [],
        total: 0,
        limit: DEFAULT_DRAWINGS_LIMIT,
        offset: 0,
        hasMore: false,
      }
  return (
    <AppShell
      user={user}
      workspaces={workspaces}
      workspace={workspace}
      favorites={favorites}
    >
      <Dashboard
        key={`${workspace?.id ?? "none"}:${favorites ? "favorites" : "all"}`}
        user={user}
        workspace={workspace}
        initialPage={initialPage}
        favorites={favorites}
      />
    </AppShell>
  )
}
