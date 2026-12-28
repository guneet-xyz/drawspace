import { expect, test, type Page } from "@playwright/test"

const origin = process.env.E2E_BASE_URL || "http://localhost:3000"
const headers = { Origin: origin }
// Longer than the autosave, preview and local recovery delays.
const QUIET_MS = 3000
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="

type Element = Record<string, unknown>
type Scene = {
  elements: Element[]
  appState: Record<string, unknown>
  files: Record<string, unknown>
}
type Stored = {
  scene: Scene
  title: string
  version: number
  updated_at: string
  thumbnail: string | null
}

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
const scene = (
  elements: Element[],
  rest: Partial<Omit<Scene, "elements">> = {},
): Scene => ({
  elements,
  appState: { viewBackgroundColor: "#ffffff" },
  files: {},
  ...rest,
})
const image = (id: string, mimeType: string, dataURL: string) => ({
  id,
  mimeType,
  dataURL,
  created: 1,
})
const base64 = (text: string) => Buffer.from(text).toString("base64")

/** What a drawing can look like before this editor has ever saved it. */
const UNSAVED_SCENES: Record<string, Scene> = {
  "Plain import": scene([
    box("a"),
    box("b", { type: "ellipse", x: 300 }),
    {
      id: "line",
      type: "freedraw",
      x: 0,
      y: 200,
      width: 100,
      height: 20,
      points: [
        [0, 0],
        [50, 20],
        [100, 0],
      ],
    },
  ]),
  "Out of order": scene([
    box("a", { index: "a3", version: 4, versionNonce: 5 }),
    box("b", { index: "a1", x: 300, version: 2, versionNonce: 6 }),
    box("gone", { index: "a0", x: 600, isDeleted: true }),
  ]),
  // Missing and renamed fields, one-sided links and links to nothing.
  "Older version": scene(
    [
      box("box", { strokeSharpness: "round", boundElementIds: ["arrow"] }),
      {
        id: "label",
        type: "text",
        x: 60,
        y: 45,
        width: 100,
        height: 25,
        text: "Hello",
        font: "20px Virgil",
        containerId: "box",
      },
      {
        id: "arrow",
        type: "arrow",
        x: 250,
        y: 60,
        width: 200,
        height: 0,
        points: [
          [0, 0],
          [200, 0],
        ],
        startBinding: { elementId: "box", focus: 0, gap: 10 },
        endBinding: { elementId: "missing", focus: 0, gap: 10 },
      },
      {
        id: "draw",
        type: "draw",
        x: 0,
        y: 200,
        width: 100,
        height: 50,
        points: [
          [10, 10],
          [110, 60],
        ],
      },
      {
        id: "elbow",
        type: "arrow",
        elbowed: true,
        x: 0,
        y: 300,
        width: 200,
        height: 80,
        points: [
          [0, 0],
          [200, 80],
        ],
      },
      box("framed", { x: 300, y: 200, frameId: "missing" }),
    ],
    { appState: { gridSize: null, zoom: 1 } },
  ),
  Images: scene(
    ["png", "svg", "broken", "missing"].map((fileId, i) =>
      box(fileId, { type: "image", fileId, x: i * 260 }),
    ),
    {
      files: {
        png: image("png", "image/png", PNG),
        // Excalidraw rewrites SVG images that have no size.
        svg: image(
          "svg",
          "image/svg+xml",
          `data:image/svg+xml;base64,${base64('<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>')}`,
        ),
        broken: image(
          "broken",
          "image/png",
          `data:image/png;base64,${base64("not an image")}`,
        ),
      },
    },
  ),
}

let accounts = 0
async function signUp(page: Page) {
  accounts += 1
  const email = `unedited-${Date.now()}-${accounts}@example.com`
  const registered = await page.request.post("/api/auth/register", {
    headers,
    data: { name: "Viewer", email, password: "testing-a-strong-password" },
  })
  expect(registered.status()).toBe(201)
  const [workspace] = await (await page.request.get("/api/workspaces")).json()
  return { email, workspaceId: workspace.id as string }
}

async function create(
  page: Page,
  workspaceId: string,
  title: string,
  content: Scene,
) {
  const created = await page.request.post("/api/drawings", {
    headers,
    data: { workspaceId, title, scene: content },
  })
  expect(created.status()).toBe(201)
  return (await created.json()).id as string
}

async function stored(page: Page, id: string): Promise<Stored> {
  return (await page.request.get(`/api/drawings/${id}`)).json()
}

async function dashboardOrder(page: Page, workspaceId: string) {
  const response = await page.request.get(
    `/api/workspaces/${workspaceId}/drawings`,
  )
  const { drawings } = await response.json()
  return drawings.map((drawing: { title: string }) => drawing.title)
}

async function open(page: Page, id: string) {
  await page.goto(`/app/drawings/${id}`)
  await ready(page)
}

async function ready(page: Page) {
  await expect(page.locator("canvas.interactive")).toBeVisible({
    timeout: 60000,
  })
  await expect(page.getByTestId("toolbar-rectangle")).toBeAttached()
}

/** Excalidraw centres a drawing when it opens. */
async function centre(page: Page) {
  const bounds = (await page.locator("canvas.interactive").boundingBox())!
  return {
    x: bounds.x + bounds.width / 2,
    y: bounds.y + bounds.height / 2,
  }
}

async function drag(
  page: Page,
  from: { x: number; y: number },
  by: { x: number; y: number },
) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 5 })
  await page.mouse.up()
}

const tool = (page: Page, name: string) =>
  page.getByTestId(`toolbar-${name}`).locator("..").click()

function recordWrites(page: Page) {
  const writes: string[] = []
  page.on("request", (request) => {
    if (request.method() !== "GET")
      writes.push(
        `${request.method()} ${new URL(request.url()).pathname.replace(/^.*\/drawings\/[^/]+/, "")}`,
      )
  })
  return writes
}

/** Everything the header's save state has said since it appeared. */
async function recordStatus(page: Page) {
  await page.addInitScript(() => {
    const seen = new Set<string>()
    Object.assign(window, { seenStatus: seen })
    new MutationObserver(() => {
      const text = document.querySelector('header [role="status"]')?.textContent
      if (text) seen.add(text)
    }).observe(document, {
      childList: true,
      characterData: true,
      subtree: true,
    })
  })
  return () =>
    page.evaluate(() => [
      ...(window as unknown as { seenStatus: Set<string> }).seenStatus,
    ])
}

/** Looks around without editing: zoom, pan, select, theme and menus. */
async function lookAround(page: Page) {
  const { x, y } = await centre(page)
  await page.mouse.move(x, y)
  await page.mouse.wheel(40, 60)
  await page.keyboard.down("Control")
  await page.mouse.wheel(0, -120)
  await page.keyboard.up("Control")
  await tool(page, "hand")
  await drag(page, { x, y }, { x: 40, y: 30 })
  await tool(page, "selection")
  await page.mouse.click(x, y)
  await page.keyboard.press("ControlOrMeta+a")
  await page.keyboard.press("Escape")
  for (const name of ["Dark", "Light"]) {
    await page.getByRole("button", { name: "Change theme" }).click()
    await page.getByRole("menuitemradio", { name }).click()
    await expect(page.getByRole("menu")).toHaveCount(0)
  }
  await page.getByTestId("main-menu-trigger").click()
  await page.getByTestId("main-menu-trigger").click()
}

test("opening, viewing and closing a drawing never looks like an edit", async ({
  page,
}) => {
  test.setTimeout(240000)
  const { workspaceId } = await signUp(page)

  // Templates are made in the browser, so use the real dialog.
  const drawings: Record<string, string> = {}
  for (const template of ["Simple flow", "Brainstorm"]) {
    await page.goto("/app")
    await page.getByRole("button", { name: "New drawing", exact: true }).click()
    await page.getByLabel("Drawing name", { exact: true }).fill(template)
    await page.getByRole("button", { name: template }).click()
    const creating = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/drawings") &&
        response.request().method() === "POST",
    )
    await page.route("**/api/drawings/*/preview", (route) => route.abort())
    await page
      .getByRole("button", { name: "Create drawing", exact: true })
      .click()
    drawings[template] = (await (await creating).json()).id
    // Leaving while the new page is still loading fails in WebKit and Firefox.
    await ready(page)
    await page.waitForLoadState("networkidle")
    await page.goto("/app")
    await page.unroute("**/api/drawings/*/preview")
  }
  for (const [title, content] of Object.entries(UNSAVED_SCENES))
    drawings[title] = await create(page, workspaceId, title, content)
  drawings.Empty = await create(page, workspaceId, "Empty", scene([]))
  const order = await dashboardOrder(page, workspaceId)

  const writes = recordWrites(page)
  const status = await recordStatus(page)
  for (const [title, id] of Object.entries(drawings)) {
    const before = await stored(page, id)
    expect(before.version, title).toBe(1)
    expect(before.thumbnail, title).toBeNull()
    let preview: string | null = null
    for (const visit of [1, 2]) {
      const label = `${title}, visit ${visit}`
      writes.length = 0
      await open(page, id)
      await lookAround(page)
      await page.waitForTimeout(QUIET_MS)
      expect(writes, label).toEqual(
        visit === 1 && title !== "Empty" ? ["POST /preview"] : [],
      )
      expect(await status(), label).toEqual(["All changes saved"])
      expect(
        await page.evaluate(
          (key) => localStorage.getItem(key),
          `drawspace:recovery:${id}`,
        ),
        label,
      ).toBeNull()
      const after = await stored(page, id)
      if (visit === 1) {
        preview = after.thumbnail
        if (title === "Empty") expect(preview).toBeNull()
        else expect(preview, label).toMatch(/^data:image\/png;base64,/)
      }
      expect(after, label).toEqual({ ...before, thumbnail: preview })
      await page.getByRole("button", { name: "Back to drawings" }).click()
      await expect(
        page.getByRole("link", { name: title, exact: true }),
      ).toBeVisible()
    }
  }
  expect(await dashboardOrder(page, workspaceId)).toEqual(order)
})

test("every kind of edit to a just-opened drawing is saved once", async ({
  page,
}) => {
  test.setTimeout(240000)
  const { workspaceId } = await signUp(page)
  const writes = recordWrites(page)
  const near = { x: 0, y: 0, dx: 200, dy: 120 }
  const visible = (drawing: Stored) =>
    drawing.scene.elements.filter((element) => !element.isDeleted)

  const edits: Record<
    string,
    { edit: () => Promise<unknown>; check: (drawing: Stored) => void }
  > = {
    draw: {
      edit: async () => {
        await tool(page, "ellipse")
        await drag(
          page,
          { x: near.x + near.dx, y: near.y + near.dy },
          { x: 80, y: 60 },
        )
      },
      check: (drawing) =>
        expect(visible(drawing).map((element) => element.type)).toEqual([
          "rectangle",
          "ellipse",
        ]),
    },
    move: {
      edit: () => drag(page, near, { x: 60, y: 40 }),
      check: (drawing) => expect(visible(drawing)[0].x).not.toBe(0),
    },
    delete: {
      edit: async () => {
        await page.mouse.click(near.x, near.y)
        await page.keyboard.press("Delete")
      },
      check: (drawing) => expect(visible(drawing)).toEqual([]),
    },
    text: {
      edit: async () => {
        await tool(page, "text")
        await page.mouse.click(near.x + near.dx, near.y + near.dy)
        await page.locator("textarea.excalidraw-wysiwyg").fill("Hi")
        await page.keyboard.press("Escape")
      },
      check: (drawing) => expect(visible(drawing)[1].text).toBe("Hi"),
    },
    colour: {
      edit: async () => {
        await page.mouse.click(near.x, near.y)
        await page.getByTestId("color-top-pick-#e03131").click()
      },
      check: (drawing) =>
        expect(visible(drawing)[0].strokeColor).toBe("#e03131"),
    },
    background: {
      edit: async () => {
        await page.getByTestId("main-menu-trigger").click()
        await page.getByTestId("color-top-pick-#f8f9fa").click()
      },
      check: (drawing) =>
        expect(drawing.scene.appState.viewBackgroundColor).toBe("#f8f9fa"),
    },
    image: {
      edit: () =>
        page.locator("canvas.interactive").evaluate((canvas, dataURL) => {
          const bytes = Uint8Array.from(atob(dataURL.split(",")[1]), (char) =>
            char.charCodeAt(0),
          )
          const dataTransfer = new DataTransfer()
          dataTransfer.items.add(
            new File([bytes], "dot.png", { type: "image/png" }),
          )
          const { left, top } = canvas.getBoundingClientRect()
          canvas.dispatchEvent(
            new DragEvent("drop", {
              bubbles: true,
              cancelable: true,
              dataTransfer,
              clientX: left + 300,
              clientY: top + 300,
            }),
          )
        }, PNG),
      check: (drawing) => {
        const { fileId } = visible(drawing)[1]
        expect(drawing.scene.files[fileId as string]).toMatchObject({
          dataURL: expect.stringMatching(/^data:image\/png;base64,/),
        })
      },
    },
    rename: {
      edit: () => page.getByLabel("Drawing title").fill("Renamed"),
      check: (drawing) => {
        expect(drawing.title).toBe("Renamed")
        expect(visible(drawing)).toHaveLength(1)
      },
    },
  }
  for (const [name, { edit, check }] of Object.entries(edits)) {
    const id = await create(page, workspaceId, name, scene([box("box")]))
    const before = await stored(page, id)
    await open(page, id)
    Object.assign(near, await centre(page))
    // Wait for the preview, so that the edit's own request is the only one left.
    await expect
      .poll(async () => (await stored(page, id)).thumbnail)
      .toBeTruthy()
    writes.length = 0
    await edit()
    await expect
      .poll(async () => (await stored(page, id)).version, { message: name })
      .toBe(2)
    await page.waitForTimeout(QUIET_MS)
    expect(writes, name).toEqual(["PATCH "])
    const after = await stored(page, id)
    check(after)
    expect(after.version, name).toBe(2)
    expect(after.updated_at > before.updated_at, name).toBe(true)
    await expect(page.getByRole("status")).toContainText("All changes saved")
  }

  const id = await create(page, workspaceId, "undo", scene([box("box")]))
  await open(page, id)
  Object.assign(near, await centre(page))
  let version = 1
  let moved: unknown
  for (const [name, edit, check] of [
    [
      "move",
      () => drag(page, near, { x: 60, y: 40 }),
      (x: unknown) => {
        moved = x
        expect(x).not.toBe(0)
      },
    ],
    [
      "undo",
      () => page.keyboard.press("ControlOrMeta+z"),
      (x: unknown) => expect(x).toBe(0),
    ],
    [
      "redo",
      () => page.keyboard.press("ControlOrMeta+Shift+z"),
      (x: unknown) => expect(x).toBe(moved),
    ],
  ] as const) {
    version += 1
    await edit()
    await expect
      .poll(async () => (await stored(page, id)).version, { message: name })
      .toBe(version)
    await page.waitForTimeout(QUIET_MS)
    const after = await stored(page, id)
    expect(after.version, name).toBe(version)
    check(visible(after)[0].x)
  }
})

test("an edit made before the drawing has finished opening is saved", async ({
  page,
}) => {
  const { workspaceId } = await signUp(page)
  const content = scene([box("box")])
  // Moves the box after Excalidraw has the drawing, but before it reports it.
  await page.addInitScript(() => {
    type App = {
      fonts?: { loadSceneFonts(): unknown }
      scene: { getElementsIncludingDeleted(): object[] }
      updateScene(scene: { elements: object[] }): void
    }
    type Fiber = { return: Fiber | null; stateNode: App | null }
    const observer = new MutationObserver(() => {
      const element = document.querySelector(".canvas-shell .excalidraw")
      const key =
        element &&
        Object.keys(element).find((name) => name.startsWith("__reactFiber$"))
      if (!key) return
      let fiber = (element as unknown as Record<string, Fiber | null>)[key]
      while (fiber && !fiber.stateNode?.fonts) fiber = fiber.return
      const app = fiber?.stateNode
      if (!app?.fonts) return
      observer.disconnect()
      const { fonts } = app
      const original = fonts.loadSceneFonts
      fonts.loadSceneFonts = () => {
        fonts.loadSceneFonts = original
        app.updateScene({
          elements: app.scene
            .getElementsIncludingDeleted()
            .map((element) => ({ ...element, x: 77 })),
        })
        Object.assign(window, { editedEarly: true })
        return original.call(fonts)
      }
    })
    observer.observe(document, { childList: true, subtree: true })
  })
  const early = await create(page, workspaceId, "Early", content)
  await open(page, early)
  expect(
    await page.evaluate(
      () => (window as unknown as { editedEarly?: boolean }).editedEarly,
    ),
  ).toBe(true)
  await expect
    .poll(async () => (await stored(page, early)).scene.elements[0].x)
    .toBe(77)
  expect((await stored(page, early)).version).toBe(2)
})

test("an edit while the first preview is being sent keeps its own preview", async ({
  page,
}) => {
  const { workspaceId } = await signUp(page)
  const id = await create(page, workspaceId, "Busy", scene([box("box")]))
  let release = () => {}
  const released = new Promise<void>((resolve) => (release = resolve))
  await page.route("**/api/drawings/*/preview", async (route) => {
    await released
    await route.continue()
  })
  const sending = page.waitForRequest("**/api/drawings/*/preview")
  await open(page, id)
  await sending
  const saving = page.waitForResponse(
    (response) => response.request().method() === "PATCH",
  )
  await drag(page, await centre(page), { x: 60, y: 40 })
  const saved = (await saving).request().postDataJSON()
  const late = page.waitForResponse("**/api/drawings/*/preview")
  release()
  expect(await (await late).json()).toEqual({ saved: false })
  const after = await stored(page, id)
  expect(after.version).toBe(2)
  expect(after.thumbnail).toBe(saved.thumbnail)
  expect(after.scene.elements[0].x).not.toBe(0)
})

test("viewers never write anything, not even a missing preview", async ({
  page,
  browser,
}) => {
  const { workspaceId } = await signUp(page)
  const id = await create(page, workspaceId, "Look only", scene([box("box")]))
  const context = await browser.newContext({ baseURL: origin })
  const visitor = await context.newPage()
  const { email } = await signUp(visitor)
  const added = await page.request.post(
    `/api/workspaces/${workspaceId}/members`,
    { headers, data: { email, role: "viewer" } },
  )
  expect(added.status()).toBe(201)
  const before = await stored(page, id)
  const writes = recordWrites(visitor)
  await visitor.goto(`/app/drawings/${id}`)
  await expect(visitor.locator("canvas.interactive")).toBeVisible({
    timeout: 60000,
  })
  await expect(visitor.getByText("View only", { exact: true })).toBeVisible()
  await visitor.waitForTimeout(QUIET_MS)
  await visitor.getByRole("button", { name: "Back to drawings" }).click()
  await expect(
    visitor.getByRole("link", { name: "Look only" }),
  ).not.toHaveCount(0)
  expect(writes).toEqual([])
  expect(await stored(page, id)).toEqual(before)
  await context.close()
})

test("a stale second tab can look around, but its edits still conflict", async ({
  page,
  context,
}) => {
  const { workspaceId } = await signUp(page)
  const id = await create(page, workspaceId, "Two tabs", scene([box("box")]))
  const stale = await context.newPage()
  await open(stale, id)
  await expect.poll(async () => (await stored(page, id)).thumbnail).toBeTruthy()
  await open(page, id)
  await drag(page, await centre(page), { x: 60, y: 40 })
  await expect.poll(async () => (await stored(page, id)).version).toBe(2)
  const newest = await stored(page, id)

  const writes = recordWrites(stale)
  await stale.bringToFront()
  await lookAround(stale)
  await stale.waitForTimeout(QUIET_MS)
  expect(writes).toEqual([])

  await stale.getByLabel("Drawing title").fill("From the old tab")
  await expect(stale.getByText("Another version was saved")).toBeVisible()
  expect(await stored(page, id)).toEqual(newest)
  // The unsaved change is offered as a download after reloading.
  stale.on("dialog", (dialog) => void dialog.accept())
  await stale.reload()
  await expect(
    stale.getByText("An older unsaved local copy is available"),
  ).toBeVisible()
  expect(await stored(page, id)).toEqual(newest)
})

test("warning, retry and recovery only apply to real edits", async ({
  page,
}) => {
  test.setTimeout(120000)
  const { workspaceId } = await signUp(page)
  const id = await create(page, workspaceId, "Offline", scene([box("box")]))
  const dialogs: string[] = []
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.type())
    void dialog.accept()
  })
  await open(page, id)
  // Browsers only warn after the page has been used.
  await page.mouse.click((await centre(page)).x, (await centre(page)).y)
  await page.reload()
  await ready(page)
  expect(dialogs).toEqual([])

  const isSave = (url: URL) => url.pathname === `/api/drawings/${id}`
  const goOffline = () =>
    page.route(isSave, (route) =>
      route.request().method() === "PATCH" ? route.abort() : route.continue(),
    )
  await goOffline()
  await drag(page, await centre(page), { x: 60, y: 40 })
  await expect(page.getByText("Your changes are not saved")).toBeVisible()
  expect((await stored(page, id)).version).toBe(1)
  await page.unroute(isSave)
  await page.getByRole("button", { name: "Retry save" }).click()
  await expect(page.getByRole("status")).toContainText("All changes saved")
  const retried = await stored(page, id)
  expect(retried.version).toBe(2)
  expect(retried.scene.elements[0].x).not.toBe(0)

  await goOffline()
  const { x, y } = await centre(page)
  await page.mouse.click(x + 60, y + 40)
  await page.keyboard.press("Delete")
  await expect(page.getByText("Your changes are not saved")).toBeVisible()
  await page.reload()
  expect(dialogs).toEqual(["beforeunload"])
  await expect(
    page.getByText("Recovered your unsaved changes from this browser"),
  ).toBeVisible({ timeout: 60000 })
  await page.unroute(isSave)
  await expect
    .poll(async () => (await stored(page, id)).scene.elements, {
      timeout: 20000,
    })
    .toEqual([])
  await page.waitForTimeout(QUIET_MS)
  expect((await stored(page, id)).version).toBe(3)
})

test("the browser's Back button returns to the latest saved drawing", async ({
  page,
}) => {
  const { workspaceId } = await signUp(page)
  const id = await create(page, workspaceId, "Before", scene([box("box")]))
  await page.goto("/app")
  await page.getByRole("link", { name: "Before", exact: true }).click()
  await ready(page)
  await page.getByLabel("Drawing title").fill("After")
  await expect.poll(async () => (await stored(page, id)).version).toBe(2)
  await expect(page.getByRole("status")).toContainText("All changes saved")
  await page.locator('header a[href="/app"]').click()
  await expect(
    page.getByRole("link", { name: "After", exact: true }),
  ).toBeVisible()
  await page.waitForLoadState("networkidle")
  await page.goBack()
  await ready(page)
  await expect(page.getByLabel("Drawing title")).toHaveValue("After")
  await page.getByLabel("Drawing title").fill("After again")
  await expect
    .poll(async () => (await stored(page, id)).title)
    .toBe("After again")
  expect((await stored(page, id)).version).toBe(3)
})

/** What this browser still holds for a drawing, by title. */
function localCopies(page: Page, id: string): Promise<string[]> {
  return page.evaluate(
    (key) =>
      Object.entries(localStorage)
        .filter(([name]) => name.startsWith(key))
        .map(([, value]) => JSON.parse(value).title)
        .sort(),
    `drawspace:recovery:${id}`,
  )
}

/** Makes an edit in this tab lose against a newer save. */
async function conflict(page: Page, id: string, title: string) {
  const { version } = await stored(page, id)
  const other = await page.request.patch(`/api/drawings/${id}`, {
    headers,
    data: { version, title: `Newer than ${title}` },
  })
  expect(other.status()).toBe(200)
  await page.getByLabel("Drawing title").fill(title)
  await expect(page.getByText("Another version was saved")).toBeVisible()
}

const OLDER_COPY = "An older unsaved local copy is available"

test("a dismissed local copy never comes back", async ({ page }) => {
  const { workspaceId } = await signUp(page)
  const id = await create(page, workspaceId, "Copy", scene([box("box")]))
  page.on("dialog", (dialog) => void dialog.accept())
  await open(page, id)
  await conflict(page, id, "Mine")
  await page.reload()
  await expect(page.getByText(OLDER_COPY)).toBeVisible({ timeout: 60000 })
  // Still offered until someone decides.
  await open(page, id)
  await expect(page.getByText(OLDER_COPY)).toBeVisible()
  await page.getByRole("button", { name: "Dismiss" }).click()
  await expect(page.getByText(OLDER_COPY)).toHaveCount(0)

  const before = await stored(page, id)
  for (let visit = 0; visit < 3; visit += 1) {
    await open(page, id)
    await page.waitForTimeout(QUIET_MS)
    await expect(page.getByText(OLDER_COPY)).toHaveCount(0)
    expect(await localCopies(page, id)).toEqual([])
  }
  const after = await stored(page, id)
  expect(after.version).toBe(before.version)
  expect(after.updated_at).toBe(before.updated_at)
})

test("local copies nobody has dismissed are all kept", async ({
  page,
  context,
}) => {
  test.setTimeout(120000)
  const { workspaceId } = await signUp(page)
  const id = await create(page, workspaceId, "Copies", scene([box("box")]))
  const notice = page.getByText(OLDER_COPY)
  const dismiss = page.getByRole("button", { name: "Dismiss" })
  page.on("dialog", (dialog) => void dialog.accept())
  await open(page, id)
  for (const title of ["Copy 1", "Copy 2"]) {
    await conflict(page, id, title)
    await page.reload()
    await ready(page)
  }
  await expect(notice).toContainText("(1 of 2)")
  expect(await localCopies(page, id)).toEqual(["Copy 1", "Copy 2"])

  // Saving an edit from another tab leaves them alone.
  const second = await context.newPage()
  await open(second, id)
  await second.getByLabel("Drawing title").fill("Saved")
  await expect.poll(async () => (await stored(page, id)).title).toBe("Saved")
  await expect(second.getByRole("status")).toContainText("All changes saved")
  expect(await localCopies(page, id)).toEqual(["Copy 1", "Copy 2"])

  // Not even one from a tab that is still open.
  await page.getByLabel("Drawing title").fill("Copy 3")
  await expect(page.getByText("Another version was saved")).toBeVisible()
  await second.getByLabel("Drawing title").fill("Saved again")
  await expect
    .poll(async () => (await stored(page, id)).title)
    .toBe("Saved again")
  await expect(second.getByRole("status")).toContainText("All changes saved")
  await second.close()
  expect(await localCopies(page, id)).toEqual(["Copy 1", "Copy 2", "Copy 3"])
  // Later edits here update this tab's copy instead of adding another one.
  await page.getByLabel("Drawing title").fill("Copy 3b")
  await expect
    .poll(() => localCopies(page, id))
    .toEqual(["Copy 1", "Copy 2", "Copy 3b"])

  // Dismissing both leaves the newer copy that they don't include.
  await dismiss.click()
  await expect(notice).toBeVisible()
  await dismiss.click()
  await expect(notice).toHaveCount(0)
  expect(await localCopies(page, id)).toEqual(["Copy 3b"])
  await open(page, id)
  await expect(notice).toBeVisible()
})

/** About 0.5 million characters as a local copy, and 0.8 million as a draft. */
const large = () =>
  scene(
    Array.from({ length: 1300 }, (_, i) =>
      box(`box-${i}`, {
        x: (i % 40) * 30,
        y: Math.floor(i / 40) * 30,
        width: 25,
        height: 25,
      }),
    ),
  )

/** Makes an edit that can't be saved, and leaves through the logo at once. */
async function editAndLeave(page: Page, id: string, title: string) {
  const isSave = (url: URL) => url.pathname === `/api/drawings/${id}`
  await open(page, id)
  await page.route(isSave, (route) =>
    route.request().method() === "PATCH" ? route.abort() : route.continue(),
  )
  await page.getByLabel("Drawing title").fill(title)
  await page.locator('header a[href="/app"]').click()
  await expect(
    page.getByRole("button", { name: "New drawing", exact: true }),
  ).toBeVisible()
  // Leaving while the new page is still loading fails in WebKit and Firefox.
  await page.waitForLoadState("networkidle")
  await page.unroute(isSave)
}

/** Expects to find such an edit on returning, and that it is saved then. */
async function quickEdit(page: Page, id: string, title: string) {
  await editAndLeave(page, id, title)
  await open(page, id)
  await expect(page.getByLabel("Drawing title")).toHaveValue(title)
  await expect
    .poll(async () => (await stored(page, id)).title, { timeout: 20000 })
    .toBe(title)
}

test("waiting copies never push out newer work", async ({ page }) => {
  test.setTimeout(240000)
  const { workspaceId } = await signUp(page)
  const id = await create(page, workspaceId, "Conflicts", large())
  const other = await create(page, workspaceId, "Other", large())
  page.on("dialog", (dialog) => void dialog.accept())
  for (let round = 1; round <= 8; round += 1) {
    await test.step(`round ${round}`, async () => {
      await open(page, id)
      await conflict(page, id, `Copy ${round}`)
      await page.reload()
      await expect(page.getByText(OLDER_COPY)).toBeVisible({ timeout: 60000 })
      expect(await localCopies(page, id)).toContain(`Copy ${round}`)
      await quickEdit(page, other, `Quick ${round}`)
    })
  }
  expect(await localCopies(page, id)).toEqual(["Copy 6", "Copy 7", "Copy 8"])
})

test("an outdated tab leaves the unsaved draft of a closed one alone", async ({
  page,
  context,
}) => {
  test.setTimeout(120000)
  const { workspaceId } = await signUp(page)
  const id = await create(page, workspaceId, "Shared", scene([box("box")]))
  const outdated = await context.newPage()
  for (const tab of [page, outdated])
    tab.on("dialog", (dialog) => void dialog.accept())
  await open(outdated, id)
  await outdated.waitForTimeout(QUIET_MS)
  const newer = await page.request.patch(`/api/drawings/${id}`, {
    headers,
    data: { version: 1, title: "Newer" },
  })
  expect(newer.status()).toBe(200)

  const closing = await context.newPage()
  await open(closing, id)
  await closing.route(`**/api/drawings/${id}`, (route) =>
    route.request().method() === "PATCH" ? route.abort() : route.continue(),
  )
  await closing.getByLabel("Drawing title").fill("Only in this browser")
  await expect(closing.getByText("Your changes are not saved")).toBeVisible()
  await closing.close()

  await outdated.bringToFront()
  await outdated.getByLabel("Drawing title").fill("Outdated")
  await expect(outdated.getByText("Another version was saved")).toBeVisible()
  await outdated.getByLabel("Drawing title").fill("Outdated, edited")
  await expect
    .poll(() => localCopies(outdated, id))
    .toEqual(["Only in this browser", "Outdated, edited"])
  await outdated.close()

  // The one that still fits is recovered, and the other one is offered.
  await open(page, id)
  await expect
    .poll(async () => (await stored(page, id)).title, { timeout: 20000 })
    .toBe("Only in this browser")
  await expect(page.getByText(OLDER_COPY)).toBeVisible()
  expect(await localCopies(page, id)).toEqual(["Outdated, edited"])
})

test("many outdated tabs leave room for newer work", async ({
  page,
  context,
}) => {
  test.setTimeout(240000)
  const { workspaceId } = await signUp(page)
  const id = await create(page, workspaceId, "Tabs", large())
  const other = await create(page, workspaceId, "Other", large())
  const tabs: Page[] = []
  for (let i = 0; i < 6; i += 1) {
    const tab = await context.newPage()
    tab.on("dialog", (dialog) => void dialog.accept())
    await open(tab, id)
    tabs.push(tab)
  }
  await page.waitForTimeout(QUIET_MS)
  await page.request.patch(`/api/drawings/${id}`, {
    headers,
    data: { version: 1, title: "Newer" },
  })
  for (const [i, tab] of tabs.entries()) {
    await tab.bringToFront()
    await tab.getByLabel("Drawing title").fill(`Tab ${i}`)
    await expect(tab.getByText("Another version was saved")).toBeVisible()
  }
  await page.bringToFront()
  await quickEdit(page, other, "Quick")
  expect(await localCopies(page, id)).toEqual(["Tab 3", "Tab 4", "Tab 5"])
  // The latest work counts, not the tab that was first.
  await tabs[3].bringToFront()
  await tabs[3].getByLabel("Drawing title").fill("Tab 3, edited")
  await expect
    .poll(() => localCopies(page, id))
    .toEqual(["Tab 3, edited", "Tab 4", "Tab 5"])
  await tabs[0].bringToFront()
  await tabs[0].getByLabel("Drawing title").fill("Tab 0, edited")
  await expect
    .poll(() => localCopies(page, id))
    .toEqual(["Tab 0, edited", "Tab 3, edited", "Tab 5"])
})

test("full storage gives up the oldest copies, but never the newest", async ({
  page,
}) => {
  test.setTimeout(120000)
  const { workspaceId } = await signUp(page)
  const id = await create(page, workspaceId, "Edited", scene([box("box")]))
  page.on("dialog", (dialog) => void dialog.accept())
  await page.goto("/app")
  const copy = (title: string) =>
    JSON.stringify({
      scene: scene([box("box", { link: "x".repeat(20000) })]),
      title,
      version: 1,
    })
  const entries = {
    "drawspace:recovery:a:stale": copy("Oldest"),
    "drawspace:recovery:b:stale:20:x": copy("Second"),
    "drawspace:recovery:a:stale:30:x": copy("Newest of A"),
    "drawspace:recovery:b:stale:40:x": copy("Newest of B"),
    "drawspace:recovery:c:stale:10:x": copy("Only one of C"),
    "drawspace:recovery:d": copy("A draft"),
    "drawspace:recovery:e:stale:10:x": "unreadable",
    "drawspace:recovery:e:stale:20:x": copy("Newest of E"),
    "another-app:stale:1": copy("Not ours"),
  }
  /** Stores these and leaves no room at all. Returns what disappears later. */
  const fill = () =>
    page.evaluate((all) => {
      for (const [name, value] of Object.entries(all))
        localStorage.setItem(name, value)
      let size = 2 ** 22
      for (let i = 0; size > 0; i += 1)
        try {
          localStorage.setItem(`filler-${i}`, "x".repeat(size))
        } catch {
          size = Math.floor(size / 2)
        }
    }, entries)
  const missing = () =>
    page.evaluate(
      (names) => names.filter((name) => localStorage.getItem(name) === null),
      Object.keys(entries),
    )

  await fill()
  await editAndLeave(page, id, "Quick")
  expect(await localCopies(page, id)).toEqual(["Quick"])
  // One was enough.
  expect(await missing()).toEqual(["drawspace:recovery:a:stale"])
  await open(page, id)
  await expect.poll(async () => (await stored(page, id)).title).toBe("Quick")

  // The same for a copy that is set aside, in what is full again.
  await expect(page.getByRole("status")).toContainText("All changes saved")
  await page.evaluate(() => localStorage.clear())
  await fill()
  await conflict(page, id, "Mine")
  expect(await localCopies(page, id)).toEqual(["Mine"])
  expect(await missing()).toEqual(["drawspace:recovery:a:stale"])

  // Nothing that is left may go, even if the edit doesn't fit.
  await page.evaluate(() => {
    localStorage.removeItem("drawspace:recovery:b:stale:20:x")
    let size = 2 ** 15
    for (let i = 0; size > 0; i += 1)
      try {
        localStorage.setItem(`more-${i}`, "x".repeat(size))
      } catch {
        size = Math.floor(size / 2)
      }
  })
  await page.getByLabel("Drawing title").fill("Mine, and longer")
  await page.waitForTimeout(QUIET_MS)
  expect(await localCopies(page, id)).toEqual(["Mine"])
  expect(await missing()).toEqual([
    "drawspace:recovery:a:stale",
    "drawspace:recovery:b:stale:20:x",
  ])
})

test("a preview request that never gets an answer keeps nobody waiting", async ({
  page,
  context,
}) => {
  test.setTimeout(240000)
  const { workspaceId } = await signUp(page)
  let unanswered = 0
  await context.route("**/api/drawings/*/preview", () => {
    unanswered += 1
  })
  const back = (on: Page) =>
    on.getByRole("button", { name: "Back to drawings" }).click()
  const onDashboard = async (on: Page) => {
    await on.waitForURL(/\/app(\?|$)/)
    await expect(
      on.getByRole("button", { name: "New drawing", exact: true }),
    ).toBeVisible()
  }
  const ways: Record<string, (on: Page) => Promise<unknown>> = {
    arrow: async (on) => {
      await back(on)
      await onDashboard(on)
    },
    logo: async (on) => {
      await on.locator('header a[href="/app"]').click()
      await onDashboard(on)
    },
    "browser Back": async (on) => {
      await on.goBack()
      await onDashboard(on)
    },
    reload: (on) => on.reload(),
    close: async (on) => {
      const closed = on.waitForEvent("close")
      await on.close({ runBeforeUnload: true })
      await closed
    },
  }
  for (const [name, leave] of Object.entries(ways))
    for (const requested of [true, false]) {
      const id = await create(page, workspaceId, name, scene([box("box")]))
      const visit = await context.newPage()
      visit.setDefaultTimeout(10000)
      const dialogs: string[] = []
      visit.on("dialog", (dialog) => {
        dialogs.push(dialog.message())
        void dialog.accept()
      })
      await visit.goto("/app")
      await visit
        .getByRole("link", { name, exact: true })
        .first()
        .click({ timeout: 30000 })
      const asked = unanswered
      await ready(visit)
      // Without this, leaving is what asks for the preview, if anything does.
      if (requested) await expect.poll(() => unanswered).toBe(asked + 1)
      await leave(visit)
      expect(dialogs, name).toEqual([])
      if (!visit.isClosed()) await visit.close()
      expect((await stored(page, id)).version).toBe(1)
    }

  // Real edits are still saved, or warned about, before leaving.
  const id = await create(page, workspaceId, "Edited", scene([box("box")]))
  const dialogs: string[] = []
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message())
    void dialog.dismiss()
  })
  const asked = unanswered
  await open(page, id)
  await expect.poll(() => unanswered).toBe(asked + 1)
  await drag(page, await centre(page), { x: 60, y: 40 })
  await back(page)
  await onDashboard(page)
  const saved = await stored(page, id)
  expect(saved.version).toBe(2)
  expect(saved.scene.elements[0].x).not.toBe(0)
  expect(saved.thumbnail).toBeTruthy()
  expect(dialogs).toEqual([])

  const other = await create(page, workspaceId, "Warned", scene([box("box")]))
  await page.route(`**/api/drawings/${other}`, (route) => route.abort())
  await open(page, other)
  await expect.poll(() => unanswered).toBe(asked + 2)
  await drag(page, await centre(page), { x: 60, y: 40 })
  await back(page)
  await expect(
    page.getByRole("dialog", { name: "Your latest changes are not saved" }),
  ).toBeVisible()
  await page.getByRole("button", { name: "Stay" }).click()
  await expect(page).toHaveURL(new RegExp(other))
  await page.unroute(`**/api/drawings/${other}`)
  await back(page)
  await onDashboard(page)
  expect((await stored(page, other)).version).toBe(2)
})
