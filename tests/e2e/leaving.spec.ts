import {
  expect,
  test,
  type BrowserContext,
  type Page,
  type Route,
} from "@playwright/test"

const origin = process.env.E2E_BASE_URL || "http://localhost:3000"
const headers = { Origin: origin }
// Playwright reuses a connection until the server closes it after 6 seconds
// without requests, and fails if both happen at the same moment.
const RETRY = { maxRetries: 2 }
const ASK = "Your latest changes are not saved"
const OLDER_COPY = "An older unsaved local copy is available"

type Element = Record<string, unknown>
type Scene = {
  elements: Element[]
  appState: Record<string, unknown>
  files: Record<string, unknown>
}
const scene = (elements: Element[], files: Scene["files"] = {}): Scene => ({
  elements,
  appState: { viewBackgroundColor: "#ffffff" },
  files,
})
const box = (id: string, rest: Element = {}): Element => ({
  id,
  type: "rectangle",
  x: 0,
  y: 0,
  width: 240,
  height: 120,
  strokeColor: "#1e1e1e",
  backgroundColor: "#ffec99",
  fillStyle: "solid",
  ...rest,
})
/** A box to move, and pen strokes around it that take about 2.6 kB each. */
const strokes = (count: number) =>
  scene([
    box("box"),
    ...Array.from({ length: count }, (_, i) => ({
      id: `stroke${i}`,
      type: "freedraw",
      x: (i % 50) * 60,
      y: 300 + Math.floor(i / 50) * 60,
      width: 40,
      height: 40,
      points: Array.from({ length: 40 }, (_, k) => [
        k + 0.12345,
        ((k * 7) % 40) + 0.54321,
      ]),
      simulatePressure: true,
      strokeColor: "#1e1e1e",
    })),
  ])

/** Small shapes that take about 0.4 kB each as a copy, and 0.6 kB as a draft. */
const boxes = (count: number) =>
  scene([
    box("box"),
    ...Array.from({ length: count }, (_, i) =>
      box(`box${i}`, {
        x: (i % 40) * 30,
        y: 200 + Math.floor(i / 40) * 30,
        width: 25,
        height: 25,
      }),
    ),
  ])
/** An image that can't be compressed: 3 bytes for every pixel. */
async function picture(page: Page, size: number) {
  const dataURL = await page.evaluate((size) => {
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = size
    const context = canvas.getContext("2d")!
    const pixels = context.createImageData(size, size)
    for (let i = 0; i < pixels.data.length; i += 65536)
      crypto.getRandomValues(pixels.data.subarray(i, i + 65536))
    for (let i = 3; i < pixels.data.length; i += 4) pixels.data[i] = 255
    context.putImageData(pixels, 0, 0)
    return canvas.toDataURL("image/png")
  }, size)
  return scene(
    [box("box", { type: "image", fileId: "photo", scale: [1, 1] })],
    {
      photo: { id: "photo", mimeType: "image/png", dataURL, created: 1 },
    },
  )
}

// One account for all these tests, because the app limits sign-ups per hour.
let account:
  | {
      workspaceId: string
      cookies: Awaited<ReturnType<BrowserContext["cookies"]>>
    }
  | undefined
async function signIn(page: Page) {
  if (!account) {
    const registered = await page.request.post("/api/auth/register", {
      headers,
      data: {
        name: "Leaver",
        email: `leaving-${Date.now()}@example.com`,
        password: "testing-a-strong-password",
      },
    })
    expect(registered.status()).toBe(201)
    const [workspace] = await (await page.request.get("/api/workspaces")).json()
    account = {
      workspaceId: workspace.id,
      cookies: await page.context().cookies(),
    }
  }
  await page.context().addCookies(account.cookies)
  return account.workspaceId
}

async function create(page: Page, content: Scene) {
  const title = `Leave ${Math.random().toString(36).slice(2)}`
  const created = await page.request.post("/api/drawings", {
    headers,
    data: { workspaceId: await signIn(page), title, scene: content },
    ...RETRY,
  })
  expect(created.status()).toBe(201)
  return { id: (await created.json()).id as string, title }
}
type Drawing = Awaited<ReturnType<typeof create>>

async function stored(page: Page, { id }: Drawing) {
  const response = await page.request.get(`/api/drawings/${id}`, RETRY)
  const drawing = await response.json()
  return {
    version: drawing.version as number,
    title: drawing.title as string,
    moved: drawing.scene.elements.find((e: Element) => e.id === "box").x !== 0,
  }
}

async function ready(page: Page) {
  await expect(page.locator("canvas.interactive")).toBeVisible({
    timeout: 60000,
  })
  await expect(page.getByTestId("toolbar-rectangle")).toBeAttached()
}
/** From the dashboard, so that the browser can go back inside the app. */
async function visit(page: Page, drawing: Drawing) {
  await page.goto("/app")
  await openAgain(page, drawing)
}
/** Without loading the page anew, so whatever is still being sent continues. */
async function openAgain(page: Page, drawing: Drawing) {
  const link = page.getByRole("link", { name: drawing.title, exact: true })
  // The dashboard can miss a click while it is still loading.
  await expect(async () => {
    if (!page.url().includes(drawing.id)) await link.click({ timeout: 5000 })
    await page.waitForURL(`**/${drawing.id}`, { timeout: 5000 })
  }).toPass({ timeout: 60000 })
  await ready(page)
}

/** Moves the selected box by one step, which takes no time at all. */
async function select(page: Page) {
  const bounds = (await page.locator("canvas.interactive").boundingBox())!
  await page.getByTestId("main-menu-trigger").click()
  await page.getByTestId("main-menu-trigger").click()
  await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + 100)
  await page.keyboard.press("ControlOrMeta+a")
  await expect(
    page.locator(".selected-shape-actions .panelColumn"),
  ).toBeVisible()
}
const edit = (page: Page) => page.keyboard.press("ArrowRight")

/** Leaves no room for a local copy, like large drawings do. */
const fillStorage = (page: Page) =>
  page.evaluate(() => {
    let size = 2 ** 22
    for (let i = 0; size > 64; i += 1)
      try {
        localStorage.setItem(`filler${i}`, "x".repeat(size))
      } catch {
        size /= 2
      }
  })

/** Makes an edit here that conflicts, and leaves the copy of it waiting. */
async function ignoreConflict(page: Page, drawing: Drawing) {
  await visit(page, drawing)
  const { version } = await stored(page, drawing)
  drawing.title = `Newer ${drawing.title}`
  const newer = await page.request.patch(`/api/drawings/${drawing.id}`, {
    headers,
    data: { version, title: drawing.title },
  })
  expect(newer.status()).toBe(200)
  await page.getByLabel("Drawing title").fill("Ignored")
  await expect(page.getByText("Another version was saved")).toBeVisible()
}
const waitingCopies = (page: Page) =>
  page.evaluate(
    () =>
      Object.keys(localStorage).filter((name) => name.includes(":stale:"))
        .length,
  )

/** With browser Back, the address changes for a moment before it is held. */
async function onDashboard(page: Page) {
  await expect(page.locator("canvas.interactive")).toHaveCount(0, {
    timeout: 15000,
  })
  await page.waitForURL(/\/app(\?|$)/)
}
const logo = (page: Page) =>
  page.locator('header a[href="/app"], header a[href="/"]').first().click()
const back = (page: Page) => page.evaluate(() => window.history.back())
const forward = (page: Page) => page.evaluate(() => window.history.forward())
const arrow = (page: Page) =>
  page.getByRole("button", { name: "Back to drawings" }).click()
const outside: Record<string, (page: Page) => Promise<unknown>> = {
  reload: (page) => page.reload(),
  "another address": (page) =>
    page.evaluate(() => void (window.location.href = "/app/settings")),
  close: async (page) => {
    const closed = page.waitForEvent("close")
    await page.close({ runBeforeUnload: true })
    await closed
  },
}
/** In one step, so that saving never starts before leaving, however slow it is. */
const renameAndLeave = (page: Page, title: string, way: string) =>
  page.evaluate(
    ([title, way]) => {
      const input = document.querySelector<HTMLInputElement>(
        '[aria-label="Drawing title"]',
      )!
      const { set } = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!
      set!.call(input, title)
      input.dispatchEvent(new Event("input", { bubbles: true }))
      if (way === "back") window.history.back()
      else
        document
          .querySelector<HTMLElement>(
            way === "logo"
              ? 'header a[href="/app"]'
              : '[aria-label="Back to drawings"]',
          )!
          .click()
    },
    [title, way],
  )
// Excalidraw has hidden dialogs of its own.
const dialog = (page: Page) =>
  page
    .getByRole("dialog")
    .filter({ has: page.getByRole("button", { name: "Stay" }) })

function recordPrompts(page: Page) {
  const prompts: string[] = []
  page.on("dialog", (prompt) => {
    prompts.push(prompt.type())
    void prompt.accept().catch(() => {})
  })
  return prompts
}

/** Answers saves of a drawing in a special way, and nothing else. */
async function answerSaves(
  page: Page,
  drawing: Drawing,
  answer: (route: Route) => unknown,
) {
  const isDrawing = (url: URL) => url.pathname === `/api/drawings/${drawing.id}`
  await page.route(isDrawing, (route) =>
    route.request().method() === "PATCH" ? answer(route) : route.continue(),
  )
  return () => page.unroute(isDrawing)
}

test.beforeEach(() => test.setTimeout(180000))

for (const [name, leave] of Object.entries({ logo, back, forward, arrow }))
  test(`an edit is saved when leaving at once: ${name}`, async ({ page }) => {
    const prompts = recordPrompts(page)
    const drawing = await create(page, scene([box("box")]))
    await visit(page, drawing)
    if (leave === forward) {
      await logo(page)
      await onDashboard(page)
      await back(page)
      await page.waitForURL(`**/${drawing.id}`)
      await ready(page)
    }
    await fillStorage(page)
    await select(page)
    await edit(page)
    await leave(page)
    await onDashboard(page)
    await expect(dialog(page)).toHaveCount(0)
    expect(prompts).toEqual([])
    expect(await stored(page, drawing)).toMatchObject({
      version: 2,
      moved: true,
    })
    // The browser's history still works the way it did.
    if (leave === back) await forward(page)
    else await back(page)
    await page.waitForURL(`**/${drawing.id}`)
    await ready(page)
    await back(page)
    await onDashboard(page)
    expect((await stored(page, drawing)).version).toBe(2)
  })

test("large drawings are saved when leaving at once", async ({ page }) => {
  const contents = {
    "many strokes": [strokes(2200)],
    "a large image": [await picture(page, 1300)],
    "two that only fit alone": [strokes(1200), strokes(1200)],
  }
  for (const [name, scenes] of Object.entries(contents))
    for (const leave of [logo, back])
      for (const content of scenes) {
        const drawing = await create(page, content)
        await visit(page, drawing)
        await select(page)
        await edit(page)
        await leave(page)
        await onDashboard(page)
        await expect(dialog(page)).toHaveCount(0)
        expect(await stored(page, drawing), name).toMatchObject({
          version: 2,
          moved: true,
        })
      }
})

/** Leaves an edit that has no room in this browser, in every possible way. */
async function leaveInEveryWay(page: Page, drawing: Drawing) {
  const isWaiting = await waitingCopies(page)
  const prompts = recordPrompts(page)
  const change = async (on: Page) => {
    const title = `Leave ${Math.random().toString(36).slice(2)}`
    await on.getByLabel("Drawing title").fill(title)
    return title
  }
  for (const [name, leave] of Object.entries({ logo, back, forward, arrow }))
    for (const isSaved of [true, false])
      await test.step(`${name}, ${isSaved ? "saved" : "offline"}`, async () => {
        await visit(page, drawing)
        if (leave === forward) {
          await logo(page)
          await onDashboard(page)
          await back(page)
          await page.waitForURL(`**/${drawing.id}`)
          await ready(page)
        }
        if (isSaved) {
          drawing.title = await change(page)
          await leave(page)
        } else {
          const restore = await answerSaves(page, drawing, (r) => r.abort())
          await change(page)
          await leave(page)
          await expect(dialog(page)).toContainText(ASK)
          await expect(dialog(page)).toContainText("you will lose them")
          await page.getByRole("button", { name: "Leave without" }).click()
          await restore()
        }
        await onDashboard(page)
        await expect(dialog(page)).toHaveCount(0)
        expect((await stored(page, drawing)).title).toBe(drawing.title)
      })
  expect(prompts).toEqual([])

  for (const [name, leave] of Object.entries(outside))
    await test.step(name, async () => {
      const other = await page.context().newPage()
      const asked = recordPrompts(other)
      await visit(other, drawing)
      await answerSaves(other, drawing, (route) => route.abort())
      await change(other)
      await leave(other)
      await expect.poll(() => asked).toEqual(["beforeunload"])
      if (!other.isClosed()) await other.close()
    })
  // Nothing was given up for these edits.
  expect(await waitingCopies(page)).toBe(isWaiting)
}

for (const kind of ["shapes", "an image"])
  test(`an ignored conflict in the same drawing costs no edit: ${kind}`, async ({
    page,
    context,
  }) => {
    const conflicting = await context.newPage()
    recordPrompts(conflicting)
    const drawing = await create(
      page,
      kind === "shapes" ? boxes(5500) : await picture(page, 850),
    )
    await ignoreConflict(conflicting, drawing)
    await conflicting.reload()
    await expect(conflicting.getByText(OLDER_COPY)).toBeVisible({
      timeout: 60000,
    })
    await conflicting.close()
    await page.goto("/app")
    expect(await waitingCopies(page)).toBe(1)
    await leaveInEveryWay(page, drawing)
  })

test("ignored conflicts in many drawings cost no edit in another", async ({
  page,
  context,
}) => {
  test.setTimeout(300000)
  const conflicting = await context.newPage()
  recordPrompts(conflicting)
  for (let i = 0; i < 9; i += 1)
    await ignoreConflict(conflicting, await create(page, boxes(1300)))
  await conflicting.close()
  await page.goto("/app")
  expect(await waitingCopies(page)).toBe(9)
  await leaveInEveryWay(page, await create(page, boxes(1300)))
})

test("an edit that is safe nowhere is never left behind without asking", async ({
  page,
}) => {
  const fail = (status: number, error: string) => (route: Route) =>
    route.fulfill({ status, json: { error } })
  const failures: Record<string, [(route: Route) => unknown, string]> = {
    offline: [(route) => route.abort(), "could not be reached"],
    "too large": [fail(413, "Drawing is too large."), "too large"],
    "signed out": [fail(401, "Please sign in."), "Please sign in"],
    "no access": [fail(404, "Not found."), "Not found"],
    conflict: [fail(409, "Changed in another tab."), "another tab"],
  }
  for (const [name, [answer, reason]] of Object.entries(failures))
    for (const leave of name === "offline" ? [logo, back, arrow] : [logo]) {
      const drawing = await create(page, scene([box("box")]))
      await visit(page, drawing)
      // Without access, not even a copy that fits would be offered again.
      if (name === "no access") await page.evaluate(() => localStorage.clear())
      else await fillStorage(page)
      await select(page)
      const restore = await answerSaves(page, drawing, answer)
      await edit(page)
      await leave(page)
      await expect(dialog(page), name).toContainText(ASK)
      await expect(dialog(page)).toContainText(reason)
      await expect(dialog(page)).toContainText("you will lose them")
      const downloading = page.waitForEvent("download")
      await page.getByRole("button", { name: "Export backup" }).last().click()
      await downloading

      await page.getByRole("button", { name: "Stay" }).click()
      await expect(dialog(page)).toHaveCount(0)
      await expect(page).toHaveURL(new RegExp(drawing.id))
      expect((await stored(page, drawing)).version).toBe(1)
      await leave(page)
      await expect(dialog(page)).toContainText(ASK)
      await page.getByRole("button", { name: "Leave without saving" }).click()
      await onDashboard(page)
      expect((await stored(page, drawing)).version).toBe(1)
      await restore()
    }
})

test("a save without an answer keeps nobody for good", async ({ page }) => {
  let held: Route[] = []
  for (const leave of [logo, back, arrow]) {
    const drawing = await create(page, scene([box("box")]))
    await visit(page, drawing)
    await fillStorage(page)
    await select(page)
    await answerSaves(page, drawing, (route) => held.push(route))
    await edit(page)
    await leave(page)
    await expect(dialog(page)).toContainText("Saving your changes…")
    await expect(dialog(page)).toContainText("Still saving", { timeout: 8000 })
    // The answer arrives after all, so there is nothing left to decide.
    if (leave === logo) for (const route of held) await route.continue()
    else await page.getByRole("button", { name: "Leave without" }).click()
    await onDashboard(page)
    expect((await stored(page, drawing)).moved).toBe(leave === logo)

    // What was left behind must not turn up later and undo newer work.
    if (leave === logo) continue
    const newer = await page.request.patch(`/api/drawings/${drawing.id}`, {
      headers,
      data: { version: 1, title: "Newer" },
    })
    expect(newer.ok()).toBe(true)
    for (const route of held.splice(0)) await route.continue().catch(() => {})
    await page.waitForTimeout(500)
    expect(await stored(page, drawing)).toEqual({
      version: 2,
      title: "Newer",
      moved: false,
    })
    held = []
  }
})

/**
 * Runs cases that mostly wait next to each other, three at a time. Each has its
 * own storage, like another browser.
 */
async function sideBySide<T>(
  page: Page,
  cases: T[],
  run: (page: Page, item: T) => Promise<void>,
) {
  await signIn(page)
  const waiting = [...cases]
  const next = async () => {
    for (let item = waiting.shift(); item; item = waiting.shift()) {
      const context = await page.context().browser()!.newContext()
      await run(await context.newPage(), item)
      await context.close()
    }
  }
  await Promise.all([next(), next(), next()])
}

/** Holds the first save back, and lets others through. */
async function holdFirstSave(page: Page, drawing: Drawing) {
  const sent: Route[] = []
  await answerSaves(page, drawing, (route) => {
    if (sent.push(route) > 1) return route.continue()
  })
  return sent
}

test("leaving without saving saves nothing, even if a save is running", async ({
  page: firstPage,
}) => {
  const cases = Object.entries({ logo, back, arrow }).flatMap(([name, leave]) =>
    [true, false].map((isRunning) => ({ name, leave, isRunning })),
  )
  await sideBySide(
    firstPage,
    cases,
    async (page, { name, leave, isRunning }) => {
      const label = `${name}, ${isRunning ? "running" : "at once"}`
      const drawing = await create(page, scene([box("box")]))
      await visit(page, drawing)
      await fillStorage(page)
      await select(page)
      const sent = await holdFirstSave(page, drawing)
      await edit(page)
      if (isRunning) await expect.poll(() => sent.length).toBe(1)
      await leave(page)
      await expect(dialog(page)).toContainText("Still saving", {
        timeout: 8000,
      })
      await page.getByRole("button", { name: "Leave without" }).click()
      await onDashboard(page)
      await page.evaluate(() => localStorage.clear())

      // Opened again before the cancelled save arrives, which nobody can stop.
      await (leave === back ? visit : openAgain)(page, drawing)
      expect(sent.length, label).toBe(1)
      expect(await stored(page, drawing), label).toMatchObject({
        version: 1,
        moved: false,
      })
      const late = await page.request.patch(`/api/drawings/${drawing.id}`, {
        headers,
        data: sent[0].request().postDataJSON(),
      })
      expect(late.status()).toBe(200)
      await page.getByLabel("Drawing title").fill("Next edit")
      await expect
        .poll(async () => (await stored(page, drawing)).title, {
          message: label,
        })
        .toBe("Next edit")
      await expect(page.getByText("Another version was saved")).toHaveCount(0)
      expect(await stored(page, drawing), label).toMatchObject({
        version: 3,
        moved: false,
      })
    },
  )
})

test("a slow save still arrives after leaving", async ({ page: firstPage }) => {
  const cases = Object.entries({ logo, back }).flatMap(([name, leave]) =>
    ["at once", "running", "two edits"].map((edits) => ({
      name,
      leave,
      edits,
    })),
  )
  await sideBySide(firstPage, cases, async (page, { name, leave, edits }) => {
    const label = `${name}, ${edits}`
    const drawing = await create(page, scene([box("box")]))
    await visit(page, drawing)
    await select(page)
    let sent = 0
    await answerSaves(page, drawing, async (route) => {
      sent += 1
      await new Promise((resolve) => setTimeout(resolve, 7000))
      await route.continue().catch(() => {})
    })
    await edit(page)
    if (edits !== "at once") await expect.poll(() => sent).toBe(1)
    if (edits === "two edits")
      await page.getByLabel("Drawing title").fill(`Second ${drawing.title}`)
    await leave(page)
    await expect.soft(dialog(page)).toContainText("continues after you leave")
    await onDashboard(page)
    await expect.soft(page.getByText("is still being saved")).toBeVisible()
    await expect
      .poll(async () => (await stored(page, drawing)).version, {
        message: label,
        timeout: 20000,
      })
      .toBe(2)
    expect(await stored(page, drawing), label).toMatchObject({
      moved: true,
      title: drawing.title,
    })
    // It is only said for as long as it is true.
    await expect(page.getByText("is still being saved")).toHaveCount(0, {
      timeout: 1500,
    })
    if (edits === "two edits") {
      // Nothing new is sent after leaving. The later edit is kept here instead.
      await expect(page.getByText("is not saved yet")).toBeVisible()
      await page.waitForTimeout(1500)
      expect(sent, label).toBe(1)
      await page.unrouteAll({ behavior: "ignoreErrors" })
      await openAgain(page, drawing)
      await expect(page.getByText("is not saved yet")).toHaveCount(0)
      await expect(page.getByLabel("Drawing title")).toHaveValue(
        `Second ${drawing.title}`,
      )
      await expect(page.getByText(OLDER_COPY)).toHaveCount(0)
      await expect
        .poll(() => stored(page, drawing), { message: label })
        .toEqual({ version: 3, title: `Second ${drawing.title}`, moved: true })
      return
    }
    expect(sent, label).toBe(1)
    const preview = await page.request.get(
      `/api/drawings/${drawing.id}/thumbnail`,
      RETRY,
    )
    expect(preview.status(), label).toBe(200)
    await expect
      .poll(() =>
        page.evaluate(
          (id) =>
            Object.keys(localStorage).filter((key) => key.includes(id)).length,
          drawing.id,
        ),
      )
      .toBe(0)
  })
})

test("nobody who signs in next sends or sees what was left behind", async ({
  page: firstPage,
}) => {
  const workspaceId = await signIn(firstPage)
  const register = async (name: string) => {
    const email = `${name}-${Date.now()}@example.com`
    const context = await firstPage.context().browser()!.newContext()
    const registered = await context.request.post("/api/auth/register", {
      headers,
      data: { name, email, password: "testing-a-strong-password" },
    })
    expect(registered.status()).toBe(201)
    await context.close()
    return email
  }
  const owner = await register("owner")
  const colleague = await register("colleague")
  const stranger = await register("stranger")
  for (const email of [owner, colleague]) {
    const added = await firstPage.request.post(
      `/api/workspaces/${workspaceId}/members`,
      { headers, data: { email, role: "editor" } },
    )
    expect(added.status()).toBe(201)
  }
  const login = async (page: Page, email: string) => {
    await page.waitForURL("**/login")
    await page.locator('input[name="email"]').fill(email)
    await page
      .locator('input[name="password"]')
      .fill("testing-a-strong-password")
    await page.keyboard.press("Enter")
    await page.waitForURL("**/app")
  }
  const signOut = async (page: Page) => {
    await page.getByRole("button", { name: /@example.com/ }).click()
    await page.getByRole("menuitem", { name: "Sign out" }).click()
    await page.waitForURL((url) => !url.pathname.startsWith("/app"))
  }
  const cases = [
    { next: colleague, tab: "this tab" },
    { next: stranger, tab: "this tab" },
    { next: colleague, tab: "another tab" },
  ]
  await sideBySide(firstPage, cases, async (page, { next, tab }) => {
    const label = `${next}, ${tab}`
    const drawing = await create(firstPage, scene([box("box")]))
    await page.context().clearCookies()
    await page.goto("/login")
    await login(page, owner)
    await page.goto(`/app?w=${workspaceId}`)
    await openAgain(page, drawing)
    await select(page)
    const sent = await holdFirstSave(page, drawing)
    await edit(page)
    await expect.poll(() => sent.length).toBe(1)
    await logo(page)
    await onDashboard(page)
    await expect.soft(page.getByText(drawing.title)).not.toHaveCount(0)
    await expect(page.getByText("is still being saved")).toBeVisible()
    const on = tab === "this tab" ? page : await page.context().newPage()
    if (on !== page) await on.goto("/app")
    await signOut(on)
    await expect
      .soft(page.getByText("is still being saved"), label)
      .toHaveCount(0, { timeout: 2000 })
    await on.getByRole("link", { name: "Sign in" }).click()
    await login(on, next)
    // What the server says, because its session ended before it got everything.
    await sent[0].fulfill({ status: 401, json: { error: "Please sign in." } })
    await page.waitForTimeout(2500)
    expect.soft(sent.length, label).toBe(1)
    expect.soft(await stored(firstPage, drawing), label).toMatchObject({
      version: 1,
      moved: false,
    })
    await expect(page.getByText(/not saved|still being saved/)).toHaveCount(0)
    if (next === stranger)
      await expect(page.getByText(drawing.title)).toHaveCount(0)
  })
})

test("an older copy never replaces an edit made while leaving", async ({
  page: firstPage,
}) => {
  const cases = ["fails while leaving", "arrives later", "fails later"]
  await sideBySide(firstPage, cases, async (page, end) => {
    const drawing = await create(page, scene([box("box")]))
    const sent: Route[] = []
    let isLoading = Promise.resolve()
    await page.route(/\/app(\?|$)/, async (route) => {
      if (route.request().headers()["next-router-prefetch"])
        return route.abort()
      await isLoading
      await route.continue().catch(() => {})
    })
    // Not from the dashboard, which would then be shown again without loading.
    await page.goto(`/app/drawings/${drawing.id}`)
    await ready(page)
    await select(page)
    await answerSaves(page, drawing, (route) =>
      sent.length < (end === "fails while leaving" ? 2 : 1)
        ? sent.push(route)
        : route.continue(),
    )
    const fail = (route: Route) =>
      route.fulfill({ status: 503, json: { error: "Try again." } })
    await edit(page)
    await expect.poll(() => sent.length).toBe(1)
    await fillStorage(page)
    let show = () => {}
    isLoading = new Promise((resolve) => (show = resolve))
    await logo(page)
    await expect(dialog(page)).toBeVisible()
    await expect(dialog(page)).toHaveCount(0, { timeout: 15000 })
    // Longer than the copy of the first edit, so there is no room for it.
    const second = `Second ${"x".repeat(140)}`
    await page.getByLabel("Drawing title").fill(second)
    if (end === "fails while leaving") {
      await fail(sent[0])
      await expect.poll(() => sent.length).toBe(2)
    }
    show()
    await onDashboard(page)
    await openAgain(page, drawing)
    if (end === "fails while leaving") {
      await sent[1].continue()
      await expect
        .poll(async () => (await stored(page, drawing)).title)
        .toBe(second)
      await page.waitForTimeout(4000)
      expect(await stored(page, drawing)).toEqual({
        version: 2,
        title: second,
        moved: true,
      })
      return
    }
    // Here the second edit was never sent, so at least that is said.
    const lost = page.getByText("was not saved")
    await expect(lost).toBeVisible()
    if (end === "arrives later") await sent[0].continue()
    else await fail(sent[0])
    await page.waitForTimeout(3000)
    await expect(lost).toBeVisible()
    await page.getByLabel("Drawing title").fill("Third")
    await expect(lost).toHaveCount(0, { timeout: 5000 })
    expect(await stored(page, drawing)).toMatchObject({
      title: "Third",
      moved: true,
    })
  })
})

test("a deleted drawing is not mentioned any more", async ({ page }) => {
  const drawing = await create(page, scene([box("box")]))
  await visit(page, drawing)
  await select(page)
  const sent = await holdFirstSave(page, drawing)
  await edit(page)
  await logo(page)
  await onDashboard(page)
  const message = page.getByText(/is still being saved|was not saved/)
  await expect(message).toBeVisible()
  await page
    .getByRole("button", { name: `Options for ${drawing.title}` })
    .click()
  await page.getByRole("menuitem", { name: "Delete drawing" }).click()
  await page
    .getByRole("button", { name: /^Delete/ })
    .last()
    .click()
  await expect(page.getByText("Drawing deleted")).toBeVisible()
  await expect.soft(message).toHaveCount(0, { timeout: 1500 })
  await sent[0].continue()
  await page.waitForTimeout(1500)
  await expect(message).toHaveCount(0)
})

test("leaving a large drawing shows something before the page freezes", async ({
  page,
}) => {
  const drawing = await create(page, strokes(1500))
  for (const name of ["logo", "back", "arrow"]) {
    await visit(page, drawing)
    await page.evaluate(() => {
      const seen = { before: "", isShown: false, first: "" }
      Object.assign(window, { seen_: seen })
      const status = () =>
        document.querySelector('header [role="status"]')!.textContent!
      // Timers, because WebKit can draw no frames for seconds after it starts.
      setInterval(() => {
        if (seen.before && status().includes("Saving")) seen.isShown = true
      }, 5)
      const start = () => (seen.before ||= status())
      window.addEventListener("click", start, true)
      window.addEventListener("popstate", start, true)
      const back = history.back.bind(history)
      history.back = () => {
        start()
        back()
      }
      // Writing the copy comes right after the first part of the heavy work.
      const setItem = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (seen.before && key.includes("recovery"))
          seen.first ||= seen.isShown ? "shown" : "frozen"
        return setItem.call(this, key, value)
      }
    })
    const title = `Large ${name}`
    await renameAndLeave(page, title, name)
    await onDashboard(page)
    const first = await page.evaluate(
      () => (window as unknown as { seen_: { first: string } }).seen_.first,
    )
    expect(first, name).toBe("shown")
    drawing.title = title
    expect((await stored(page, drawing)).title).toBe(title)
  }
})

test("opening a drawing again while it is still being saved loses nothing", async ({
  page,
}) => {
  for (const order of ["old save first", "new save first", "no answer yet"]) {
    const drawing = await create(page, scene([box("box")]))
    await visit(page, drawing)
    await select(page)
    const sent = await holdFirstSave(page, drawing)
    await edit(page)
    if (order === "no answer yet") {
      // The server has it, but a second edit is only here.
      await expect.poll(() => sent.length).toBe(1)
      const { title } = drawing
      await page.getByLabel("Drawing title").fill(`Second ${title}`)
      const arrived = await page.request.patch(`/api/drawings/${drawing.id}`, {
        headers,
        data: sent[0].request().postDataJSON(),
      })
      expect(arrived.status()).toBe(200)
    }
    await logo(page)
    await onDashboard(page)
    await openAgain(page, drawing)
    await expect(page.getByText("Recovered your unsaved changes")).toBeVisible()
    if (order === "no answer yet") {
      await expect(page.getByText(OLDER_COPY)).toHaveCount(0)
      await expect(page.getByLabel("Drawing title")).toHaveValue(/^Second/)
      await expect
        .poll(() => stored(page, drawing))
        .toMatchObject({ version: 3, moved: true })
    }
    if (order === "old save first") {
      await sent[0].continue()
      await expect
        .poll(async () => (await stored(page, drawing)).version)
        .toBe(2)
    }
    await page.getByLabel("Drawing title").fill("Opened again")
    await expect
      .poll(async () => (await stored(page, drawing)).title)
      .toBe("Opened again")
    if (order === "new save first") await sent[0].continue()
    await page.waitForTimeout(1500)
    expect(await stored(page, drawing), order).toMatchObject({
      title: "Opened again",
      moved: true,
    })
    await expect(page.getByText("Another version was saved")).toHaveCount(0)
    await expect(page.getByText("was not saved")).toHaveCount(0)
    drawing.title = "Opened again"
    await page.reload()
    await ready(page)
    await expect(page.getByText(OLDER_COPY)).toHaveCount(0)
    await page.request.delete(`/api/drawings/${drawing.id}`, { headers })
  }
})

test("a copy that could not be saved after leaving is mentioned", async ({
  page,
}) => {
  const drawing = await create(page, scene([box("box")]))
  await visit(page, drawing)
  await select(page)
  await answerSaves(page, drawing, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 7000))
    await route.abort()
  })
  await edit(page)
  await logo(page)
  await onDashboard(page)
  await expect(page.getByText("is still being saved")).toBeVisible()
  await expect(page.getByText("is not saved yet")).toBeVisible()
  await openAgain(page, drawing)
  await expect(page.getByText("is not saved yet")).toHaveCount(0)
  await expect(page.getByText("Recovered your unsaved changes")).toBeVisible()
})

test("the message is not shown for a moment only", async ({ page }) => {
  for (const [delay, isShown] of [
    [650, false],
    [1600, true],
  ] as const) {
    const drawing = await create(page, scene([box("box")]))
    await visit(page, drawing)
    await fillStorage(page)
    await answerSaves(page, drawing, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, delay))
      await route.continue()
    })
    await page.evaluate(() => {
      const times: number[] = []
      Object.assign(window, { times_: times })
      setInterval(() => {
        if (document.body.innerText.includes("Saving your changes…"))
          times.push(performance.now())
      }, 15)
    })
    await renameAndLeave(page, `Shown ${isShown}`, "logo")
    await onDashboard(page)
    const shown = await page.evaluate(() => {
      const { times_: times } = window as unknown as { times_: number[] }
      return times.length ? times[times.length - 1] - times[0] : 0
    })
    if (isShown) expect(shown).toBeGreaterThan(850)
    else expect(shown).toBe(0)
    expect((await stored(page, drawing)).title).toBe(`Shown ${isShown}`)
  }
})

test("staying returns the keyboard to where it was", async ({ page }) => {
  const drawing = await create(page, scene([box("box")]))
  await visit(page, drawing)
  await answerSaves(page, drawing, (route) => route.abort())
  const title = page.getByLabel("Drawing title")
  const stay = {
    button: () => page.getByRole("button", { name: "Stay" }).click(),
    Escape: () => page.keyboard.press("Escape"),
  }
  await fillStorage(page)
  await select(page)
  for (const leave of [logo, back, arrow])
    for (const [name, close] of Object.entries(stay)) {
      await edit(page)
      await leave(page)
      await expect(dialog(page)).toContainText(ASK)
      await close()
      await expect(page.locator(".excalidraw-container")).toBeFocused()
      await page.keyboard.press("r")
      await expect(page.getByTestId("toolbar-rectangle"), name).toBeChecked()
      await page.keyboard.press("v")
      await expect(page.getByTestId("toolbar-selection")).toBeChecked()
      await page.keyboard.press("ControlOrMeta+a")
    }
  for (const leave of [logo, back]) {
    await title.fill("Renamed")
    await leave(page)
    await expect(dialog(page)).toContainText(ASK)
    await page.keyboard.press("Escape")
    await expect(title).toBeFocused()
  }
  // Someone who uses the keyboard continues from the link they were on.
  const link = page.locator('header a[href="/app"]')
  await link.focus()
  await page.keyboard.press("Enter")
  await expect(dialog(page)).toContainText(ASK)
  await page.keyboard.press("Escape")
  await expect(link).toBeFocused()
})

test("large text leaves every button of the dialog within reach", async ({
  page: firstPage,
}) => {
  const reachable = async (page: Page, label: string, buttons: string[]) => {
    for (const [width, height] of [
      [320, 640],
      [640, 320],
      [568, 320],
    ]) {
      await page.setViewportSize({ width, height })
      const size = `${label}, ${width} x ${height}`
      const isOnScreen = (name: string) =>
        dialog(page)
          .getByRole("button", { name })
          .evaluate((button) => {
            const box = button.getBoundingClientRect()
            const text = document.createRange()
            text.selectNodeContents(button)
            const label = text.getBoundingClientRect()
            return (
              [box, label].every(
                ({ left, top, right, bottom }) =>
                  left >= 0 &&
                  top >= 0 &&
                  right <= innerWidth &&
                  bottom <= innerHeight,
              ) &&
              label.left >= box.left &&
              label.right <= box.right &&
              [box.top + 4, box.bottom - 4].every((y) =>
                button.contains(
                  document.elementFromPoint(box.left + box.width / 2, y),
                ),
              )
            )
          })
      // By scrolling, like a finger does.
      const middle = [width / 2, height / 2] as const
      await page.mouse.move(...middle)
      for (const name of buttons)
        await expect(async () => {
          for (const by of [-2000, ...Array(12).fill(60)]) {
            if (by) await page.mouse.wheel(0, by)
            await page.waitForTimeout(40)
            if (await isOnScreen(name)) return
          }
          throw new Error(`${size}: can't scroll to ${name}`)
        }).toPass({ timeout: 8000 })
      // With the keyboard.
      const seen = new Set<string>()
      for (let i = 0; i < buttons.length + 1; i += 1) {
        await page.keyboard.press("Tab")
        const name = await page.evaluate(
          () => document.activeElement?.textContent?.trim() ?? "",
        )
        if (!buttons.includes(name)) continue
        await expect.poll(() => isOnScreen(name), `${size}: ${name}`).toBe(true)
        seen.add(name)
      }
      expect([...seen].sort(), size).toEqual([...buttons].sort())
      expect(
        await dialog(page).evaluate((d) => d.scrollWidth <= d.clientWidth),
        `${size}: nothing is cut off on the right`,
      ).toBe(true)
    }
  }
  const all = ["Leave without saving", "Export backup", "Stay"]
  await sideBySide(firstPage, ["not kept", "kept"], async (page, label) => {
    const drawing = await create(page, scene([box("box")]))
    await page.setViewportSize({ width: 1280, height: 720 })
    await visit(page, drawing)
    if (label === "not kept") await fillStorage(page)
    const held: Route[] = []
    let isOffline = false
    await answerSaves(page, drawing, (route) =>
      isOffline ? route.abort() : held.push(route),
    )
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%"
    })
    await page.getByLabel("Drawing title").fill("Large text")
    await page.getByRole("button", { name: "Back to drawings" }).click()
    await expect(dialog(page)).toContainText("Still saving", { timeout: 8000 })
    await reachable(page, `slow, ${label}`, all)
    isOffline = true
    await held[0].abort()
    await expect(dialog(page)).toContainText(ASK)
    await reachable(page, `failed, ${label}`, all)
    await page.getByRole("button", { name: "Leave without" }).click()
    await onDashboard(page)
  })
})

test("an edit that is kept in this browser is left without asking", async ({
  page,
}) => {
  const prompts = recordPrompts(page)
  for (const leave of [logo, back]) {
    const drawing = await create(page, scene([box("box")]))
    await visit(page, drawing)
    await select(page)
    const restore = await answerSaves(page, drawing, (route) => route.abort())
    await edit(page)
    await leave(page)
    await onDashboard(page)
    await expect(dialog(page)).toHaveCount(0)
    await restore()
    await visit(page, drawing)
    await expect(page.getByText("Recovered your unsaved changes")).toBeVisible()
    await expect
      .poll(async () => (await stored(page, drawing)).moved, { timeout: 15000 })
      .toBe(true)
    expect((await stored(page, drawing)).version).toBe(2)
  }
  expect(prompts).toEqual([])
})

test("a save that arrives without an answer is not someone else's", async ({
  page,
}) => {
  const silently = async (route: Route) => {
    await route.fetch()
    await route.abort()
  }
  // Leaving: the edit is on the server, and its local copy is not needed.
  const left = await create(page, scene([box("box")]))
  await visit(page, left)
  await select(page)
  const restore = await answerSaves(page, left, silently)
  await edit(page)
  await logo(page)
  await onDashboard(page)
  await restore()
  await visit(page, left)
  await page.waitForTimeout(3000)
  await expect(page.getByText(OLDER_COPY)).toHaveCount(0)
  await expect(page.getByText("Another version was saved")).toHaveCount(0)
  expect(await stored(page, left)).toMatchObject({ version: 2, moved: true })

  // Staying: the next edit is saved on top of it.
  const drawing = await create(page, scene([box("box")]))
  await visit(page, drawing)
  await select(page)
  const answerAgain = await answerSaves(page, drawing, silently)
  await edit(page)
  await expect(page.getByText("Your changes are not saved")).toBeVisible()
  await answerAgain()
  await page.getByLabel("Drawing title").fill("On top")
  await expect
    .poll(async () => (await stored(page, drawing)).title)
    .toBe("On top")
  await expect(page.getByText("Another version was saved")).toHaveCount(0)
  expect(await stored(page, drawing)).toMatchObject({ version: 3, moved: true })
})

test("leaving the site warns about an unsaved edit", async ({
  page,
  context,
}) => {
  test.setTimeout(180000)
  const ways = { ...outside }
  // Browsers don't wait long for a page that is slow to say it has edits.
  ways["close a large drawing"] = ways.close
  for (const [name, leave] of Object.entries(ways)) {
    const drawing = await create(
      page,
      name.includes("large") ? strokes(2200) : scene([box("box")]),
    )
    const other = await context.newPage()
    const prompts = recordPrompts(other)
    await visit(other, drawing)
    await fillStorage(other)
    await select(other)
    await answerSaves(other, drawing, (route) => route.abort())
    await edit(other)
    await leave(other)
    await expect.poll(() => prompts, name).toEqual(["beforeunload"])
    if (!other.isClosed()) await other.close()
    const next = await context.newPage()
    await next.goto("/login")
    await next.evaluate(() => localStorage.clear())
    await next.close()
  }

  // If there is room, what was drawn just before is there on returning.
  for (const [name, leave] of Object.entries(ways)) {
    if (name.includes("large")) continue
    const drawing = await create(page, scene([box("box")]))
    const other = await context.newPage()
    recordPrompts(other)
    await visit(other, drawing)
    await select(other)
    await answerSaves(other, drawing, (route) => route.abort())
    await edit(other)
    await leave(other)
    if (!other.isClosed()) {
      await other.waitForLoadState()
      await other.close()
    }
    expect((await stored(page, drawing)).moved, name).toBe(false)
    await visit(page, drawing)
    await expect
      .poll(async () => (await stored(page, drawing)).moved, {
        message: name,
        timeout: 20000,
      })
      .toBe(true)
  }
})

test("a guest drawing that doesn't fit in this browser asks before leaving", async ({
  page,
}) => {
  const toSignup = (on: Page) => on.locator('header a[href="/signup"]').click()
  for (const [leave, target] of [
    [logo, /\/$/],
    [back, /\/$/],
    [arrow, /\/$/],
    [toSignup, /\/signup$/],
  ] as const) {
    await page.goto("/")
    await page.evaluate(() => localStorage.clear())
    await page.locator('a[href="/guest"]').first().click()
    await ready(page)
    await page.waitForTimeout(500)
    await fillStorage(page)
    await page.getByLabel("Drawing title").fill("Too big")
    await leave(page)
    await expect(dialog(page)).toContainText(ASK)
    await expect(dialog(page)).toContainText("Browser storage is full")
    await page.getByRole("button", { name: "Stay" }).click()
    await expect(page.getByLabel("Drawing title")).toHaveValue("Too big")

    // With room again, it is kept and leaving doesn't ask.
    await page.evaluate(() => {
      for (const name of Object.keys(localStorage))
        if (name.startsWith("filler")) localStorage.removeItem(name)
    })
    await page.getByLabel("Drawing title").fill("Fits")
    await leave(page)
    await page.waitForURL(target)
    expect(
      await page.evaluate(
        () => JSON.parse(localStorage.getItem("drawspace:guest")!).title,
      ),
    ).toBe("Fits")
  }

  const prompts = recordPrompts(page)
  await page.goto("/guest")
  await ready(page)
  await page.getByLabel("Drawing title").fill("Kept")
  await page.reload()
  await ready(page)
  expect(prompts).toEqual([])
  await fillStorage(page)
  await page.getByLabel("Drawing title").fill(`Too big ${"x".repeat(140)}`)
  await page.reload()
  expect(prompts).toEqual(["beforeunload"])
})

test("phones show whether an edit is saved", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 })
  const drawing = await create(page, scene([box("box")]))
  await visit(page, drawing)
  const status = page.locator('header [role="status"]')
  const icon = status.locator("svg:visible")
  await expect(status).toHaveText("All changes saved")
  await expect(icon).toHaveCount(1)
  /** Everything is on the screen, and nothing covers something else. */
  const fits = () =>
    page.evaluate(() => {
      const items = [
        ...document.querySelectorAll(
          "header a, header button, header input, header [role=status]",
        ),
      ]
        .filter((element) => element.checkVisibility())
        .map((element) => element.getBoundingClientRect())
        .sort((a, b) => a.left - b.left)
      return items.every(
        ({ left, right }, i) =>
          left >= (items[i - 1]?.right ?? 0) && right <= window.innerWidth,
      )
    })
  for (const width of [320, 360, 375, 390, 414, 639, 640, 768]) {
    await page.setViewportSize({ width, height: 700 })
    await expect.poll(fits, `${width} px`).toBe(true)
  }
  await page.setViewportSize({ width: 320, height: 700 })
  await expect(page.locator("header").getByText("Share")).toHaveText("Share")
  const restore = await answerSaves(page, drawing, (route) => route.abort())
  await page.getByLabel("Drawing title").fill("On a phone")
  await expect(status).toHaveText("Unsaved changes")
  await expect(icon).toHaveCount(1)
  await expect(status).toHaveText("Not saved")
  await expect(icon).toHaveCount(1)
  expect(await fits()).toBe(true)
  await restore()
  await page.getByRole("button", { name: "Retry save" }).click()
  await expect(status).toHaveText("All changes saved")
})
