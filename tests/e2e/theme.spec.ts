import { spawn } from "node:child_process"
import { readFile } from "node:fs/promises"
import { createServer } from "node:net"
import { expect, test, type Page } from "@playwright/test"

const origin = process.env.E2E_BASE_URL || "http://localhost:3000"
const headers = { Origin: origin }
const THEME_KEY = "drawspace:theme"
const DARK_BACKGROUND = "rgb(31, 28, 38)"
const BAD_SHARE_LINK = `/share/${"a".repeat(43)}`

const html = (page: Page) => page.locator("html")
const themeButton = (page: Page) =>
  page.getByRole("button", { name: "Change theme" })

async function chooseTheme(page: Page, name: "System" | "Light" | "Dark") {
  await themeButton(page).click()
  await page.getByRole("menuitemradio", { name }).click()
  await expect(page.getByRole("menu")).toHaveCount(0)
}

/** Records whether each frame is light or dark, including a still-empty page. */
async function recordFrames(page: Page) {
  await page.addInitScript(() => {
    const frames: string[] = []
    Object.assign(window, { frames })
    const isLight = (color: string) =>
      Number(/\d+(\.\d+)?/.exec(color)?.[0]) > 127
    const sample = () => {
      const root = document.documentElement
      if (root) {
        const background =
          document.body && getComputedStyle(document.body).backgroundColor
        // Until there is a background the browser's own page colour shows. It is
        // the opposite of the default text colour.
        const light =
          background && background !== "rgba(0, 0, 0, 0)"
            ? isLight(background)
            : !isLight(getComputedStyle(root).color)
        frames.push(light ? "light" : "dark")
      }
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  })
  return () =>
    page.evaluate(() => [
      ...new Set((window as unknown as { frames: string[] }).frames),
    ])
}

/** A second copy of the built app whose database is unreachable. */
async function startBrokenServer() {
  const probe = createServer()
  const port = await new Promise<number>((resolve) =>
    probe.listen(0, () => resolve((probe.address() as { port: number }).port)),
  )
  await new Promise((resolve) => probe.close(resolve))
  const url = `http://localhost:${port}`
  const server = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "-p", String(port)],
    {
      env: {
        ...process.env,
        APP_URL: url,
        DATABASE_URL: "postgres://nobody:nothing@127.0.0.1:1/none",
      },
      stdio: "ignore",
    },
  )
  await expect
    .poll(
      () =>
        fetch(`${url}/login`).then(
          (response) => response.ok,
          () => false,
        ),
      { timeout: 30000 },
    )
    .toBe(true)
  return {
    url,
    stop: () =>
      new Promise<void>((resolve) => {
        server.once("exit", () => resolve())
        server.kill()
      }),
  }
}

/** Changes only Excalidraw's own copy of the theme, behind the app's back. */
function forceCanvasTheme(page: Page, theme: "light" | "dark") {
  return page.evaluate((theme) => {
    type Fiber = {
      return: Fiber | null
      stateNode: {
        actionManager?: unknown
        setState(state: { theme: string }): void
      } | null
    }
    const element = document.querySelector(".canvas-shell .excalidraw")!
    const key = Object.keys(element).find((name) =>
      name.startsWith("__reactFiber$"),
    )!
    let fiber = (element as unknown as Record<string, Fiber | null>)[key]
    while (fiber && !fiber.stateNode?.actionManager) fiber = fiber.return
    if (!fiber) throw new Error("Excalidraw's component was not found")
    fiber.stateNode!.setState({ theme })
  }, theme)
}

/** The top-left pixel is always canvas background, never drawing. */
function cornerPixel(page: Page, dataUrl: string) {
  return page.evaluate(async (src) => {
    const image = new Image()
    image.src = src
    await image.decode()
    const canvas = document.createElement("canvas")
    const context = canvas.getContext("2d")!
    context.drawImage(image, 0, 0)
    return [...context.getImageData(0, 0, 1, 1).data]
  }, dataUrl)
}

async function createDrawing(page: Page, title: string) {
  const registered = await page.request.post("/api/auth/register", {
    headers,
    data: {
      name: "Theme Tester",
      email: `theme-${Date.now()}@example.com`,
      password: "testing-a-strong-password",
    },
  })
  expect(registered.status()).toBe(201)
  const [workspace] = await (await page.request.get("/api/workspaces")).json()
  const created = await page.request.post("/api/drawings", {
    headers,
    data: {
      workspaceId: workspace.id,
      title,
      scene: {
        elements: [
          {
            id: "box",
            type: "rectangle",
            x: 0,
            y: 0,
            width: 240,
            height: 120,
            strokeColor: "#1e1e1e",
            backgroundColor: "#ffec99",
            fillStyle: "solid",
          },
        ],
        appState: { viewBackgroundColor: "#ffffff" },
        files: {},
      },
    },
  })
  expect(created.status()).toBe(201)
  return (await created.json()).id as string
}

test("theme follows the device by default and reacts to changes", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" })
  await page.goto("/")
  await expect(html(page)).toHaveAttribute("data-theme", "dark")
  await expect(html(page)).toHaveCSS("color-scheme", "dark")
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
    "content",
    "#1a1820",
  )
  await themeButton(page).click()
  await expect(
    page.getByRole("menuitemradio", { name: "System" }),
  ).toHaveAttribute("aria-checked", "true")
  await page.keyboard.press("Escape")

  await page.emulateMedia({ colorScheme: "light" })
  await expect(html(page)).toHaveAttribute("data-theme", "light")
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
    "content",
    "#6960d7",
  )
  expect(
    await page.evaluate((key) => localStorage.getItem(key), THEME_KEY),
  ).toBeNull()
})

test("theme choice works by keyboard, survives a reload and reaches other tabs", async ({
  page,
  context,
}) => {
  await page.goto("/login")
  const other = await context.newPage()
  await other.goto("/guest")
  await expect(other.locator("canvas.interactive")).toBeVisible({
    timeout: 60000,
  })
  await expect(html(other)).toHaveAttribute("data-theme", "light")

  await themeButton(page).focus()
  await page.keyboard.press("Enter")
  await expect(
    page.getByRole("menuitemradio", { name: "System" }),
  ).toBeFocused()
  await page.keyboard.press("End")
  await expect(page.getByRole("menuitemradio", { name: "Dark" })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(html(page)).toHaveAttribute("data-theme", "dark")
  await expect(themeButton(page)).toBeFocused()

  await expect(html(other)).toHaveAttribute("data-theme", "dark")
  await expect(
    other.locator(".canvas-shell .excalidraw.theme--dark").first(),
  ).toBeVisible()

  await page.reload()
  await expect(html(page)).toHaveAttribute("data-theme", "dark")
  await page.goto("/signup")
  await expect(html(page)).toHaveAttribute("data-theme", "dark")
  await chooseTheme(page, "System")
  await expect(html(page)).toHaveAttribute("data-theme", "light")
  await expect(html(other)).toHaveAttribute("data-theme", "light")
})

test("the chosen theme is there from the first paint without hydration errors", async ({
  page,
}) => {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().includes("404"))
      errors.push(message.text())
  })
  await page.addInitScript((key) => {
    localStorage.setItem(key, "dark")
    const seen = new Set<string>()
    Object.assign(window, { seenBackgrounds: seen })
    const sample = () => {
      if (document.body)
        seen.add(getComputedStyle(document.body).backgroundColor)
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  }, THEME_KEY)
  for (const path of ["/", "/login", "/forgot-password", "/guest", "/nope"]) {
    await page.goto(path)
    await page.waitForLoadState("networkidle")
    expect(
      await page.evaluate(() => [
        ...(window as unknown as { seenBackgrounds: Set<string> })
          .seenBackgrounds,
      ]),
      path,
    ).toEqual([DARK_BACKGROUND])
    await expect(page.locator('meta[name="theme-color"]')).toHaveCount(1)
  }
  expect(errors).toEqual([])

  // The theme is already right before any of the app's own scripts run.
  await page.route("**/_next/static/**/*.js*", (route) => route.abort())
  await page.goto("/login")
  await expect(page.locator("body")).toHaveCSS(
    "background-color",
    DARK_BACKGROUND,
  )
})

test("error pages and unavailable shared links use the chosen theme without a flash", async ({
  page,
}) => {
  const broken = await startBrokenServer()
  try {
    const frames = await recordFrames(page)
    let delay = 0
    await page.route("**/_next/static/**/*.js*", async (route) => {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
      await route.continue()
    })
    for (const [device, choice, expected] of [
      ["light", "Dark", "dark"],
      ["dark", "Light", "light"],
      ["dark", "System", "dark"],
    ] as const) {
      await page.emulateMedia({ colorScheme: device })
      for (const [site, heading] of [
        [origin, "This space is a little empty"],
        [broken.url, "We couldn’t load this space"],
      ]) {
        delay = 0
        await page.goto(`${site}/login`)
        await chooseTheme(page, choice)
        for (delay of [0, 400]) {
          const label = `${heading}, ${choice} on a ${device} device, ${delay} ms`
          await page.goto(site + BAD_SHARE_LINK)
          await expect(
            page.getByRole("heading", { name: heading }),
          ).toBeVisible()
          await expect(html(page), label).toHaveAttribute(
            "data-theme",
            expected,
          )
          await expect(page.locator('meta[name="theme-color"]')).toHaveCount(1)
          expect(await frames(), label).toEqual([expected])
        }
      }
    }
  } finally {
    await broken.stop()
  }
})

test("the canvas, its own menu and its shortcut share the app's theme", async ({
  page,
}) => {
  await page.goto("/guest")
  const editor = page.locator(".canvas-shell .excalidraw").first()
  const canvas = page.locator("canvas.interactive")
  await expect(canvas).toBeVisible({ timeout: 60000 })
  await expect(editor).not.toHaveClass(/theme--dark/)

  await chooseTheme(page, "Dark")
  await expect(editor).toHaveClass(/theme--dark/)

  await page.getByTestId("main-menu-trigger").click()
  await expect(page.getByRole("radio", { name: "Dark mode" })).toBeChecked()
  await page.getByRole("radio", { name: "Light mode" }).check({ force: true })
  await expect(html(page)).toHaveAttribute("data-theme", "light")
  await expect(editor).not.toHaveClass(/theme--dark/)
  await page.getByTestId("main-menu-trigger").click()

  await canvas.click({ position: { x: 350, y: 250 } })
  await page.keyboard.press("Alt+Shift+KeyD")
  await expect(html(page)).toHaveAttribute("data-theme", "dark")
  await expect(editor).toHaveClass(/theme--dark/)
  await themeButton(page).click()
  await expect(
    page.getByRole("menuitemradio", { name: "Dark" }),
  ).toHaveAttribute("aria-checked", "true")
})

test("the theme shortcut keeps the page and canvas together wherever the focus is", async ({
  page,
}) => {
  await page.goto("/guest")
  const editor = page.locator(".canvas-shell .excalidraw").first()
  const canvas = page.locator("canvas.interactive")
  await expect(canvas).toBeVisible({ timeout: 60000 })
  let dark = false
  const expectTheme = async (where: string) => {
    await expect(html(page), where).toHaveAttribute(
      "data-theme",
      dark ? "dark" : "light",
    )
    await expect(editor, where).toHaveClass(
      dark ? /theme--dark/ : /^(?!.*theme--dark)/,
    )
  }
  const press = async (where: string) => {
    for (let times = 0; times < 2; times += 1) {
      await page.keyboard.press("Alt+Shift+KeyD")
      dark = !dark
      await expectTheme(where)
    }
  }

  const tool = page.getByTestId("toolbar-rectangle")
  await tool.locator("..").click()
  await press("toolbar tool, clicked")
  await tool.focus()
  await press("toolbar tool, focused")

  const stroke = page.getByTestId("strokeWidth-bold")
  await stroke.locator("..").click()
  await press("stroke width, clicked")
  await stroke.focus()
  await press("stroke width, focused")

  const opacity = page.locator('.canvas-shell input[type="range"]')
  await opacity.click()
  await press("opacity, clicked")
  await opacity.focus()
  await press("opacity, focused")

  await page.getByTestId("main-menu-trigger").click()
  const darkMode = page.getByRole("radio", { name: "Dark mode" })
  await darkMode.locator("..").click()
  dark = true
  await expectTheme("canvas menu choice")
  await press("canvas menu, clicked")
  await darkMode.focus()
  await press("canvas menu, focused")
  await page.getByTestId("main-menu-trigger").click()

  // Typing is left alone.
  await page.getByTestId("toolbar-text").locator("..").click()
  await canvas.click({ position: { x: 600, y: 300 } })
  const text = page.locator("textarea.excalidraw-wysiwyg")
  await text.pressSequentially("Dd")
  await page.keyboard.press("Alt+Shift+KeyD")
  await text.pressSequentially("dD")
  await expect(text).toHaveValue(/^Dd.*dD$/)
  await expectTheme("typing on the canvas")
})

test("switching theme never saves or changes a drawing, and previews and exports stay light", async ({
  page,
  browser,
  browserName,
}) => {
  const id = await createDrawing(page, "Theme safe sketch")
  const stored = async () =>
    (await page.request.get(`/api/drawings/${id}`)).json()
  await page.goto(`/app/drawings/${id}`)
  const editor = page.locator(".canvas-shell .excalidraw").first()
  await expect(editor).toBeVisible({ timeout: 60000 })
  // Opening a drawing without a preview adds one; let that finish first.
  await expect
    .poll(async () => (await stored()).thumbnail, { timeout: 30000 })
    .toBeTruthy()
  await expect(page.getByRole("status")).toContainText("All changes saved")
  const before = await stored()
  expect(before.version).toBe(1)

  const writes: string[] = []
  page.on("request", (request) => {
    if (request.method() !== "GET")
      writes.push(`${request.method()} ${request.url()}`)
  })
  const statuses = await page.evaluateHandle(() => {
    const seen: string[] = []
    const status = document.querySelector('[role="status"]')!
    new MutationObserver(() => seen.push(status.textContent ?? "")).observe(
      status,
      { childList: true, characterData: true, subtree: true },
    )
    return seen
  })
  await chooseTheme(page, "Dark")
  await expect(editor).toHaveClass(/theme--dark/)
  await chooseTheme(page, "Light")
  await expect(editor).not.toHaveClass(/theme--dark/)
  await page.emulateMedia({ colorScheme: "dark" })
  await chooseTheme(page, "System")
  await expect(editor).toHaveClass(/theme--dark/)
  await page.getByTestId("main-menu-trigger").click()
  await page.getByRole("radio", { name: "Light mode" }).locator("..").click()
  await expect(editor).not.toHaveClass(/theme--dark/)
  await page.keyboard.press("Alt+Shift+KeyD")
  await expect(editor).toHaveClass(/theme--dark/)
  await page.getByTestId("main-menu-trigger").click()
  await page.getByTestId("toolbar-rectangle").locator("..").click()
  await page.keyboard.press("Alt+Shift+KeyD")
  await expect(html(page)).toHaveAttribute("data-theme", "light")
  await expect(editor).not.toHaveClass(/theme--dark/)
  // If the canvas ever holds another theme, it returns to the page's.
  await editor.evaluate((element) => {
    Object.assign(window, { canvasThemes: [] })
    new MutationObserver(() =>
      (window as unknown as { canvasThemes: boolean[] }).canvasThemes.push(
        element.classList.contains("theme--dark"),
      ),
    ).observe(element, { attributeFilter: ["class"] })
  })
  await forceCanvasTheme(page, "dark")
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { canvasThemes: boolean[] }).canvasThemes
            .length,
      ),
    )
    .toBeGreaterThan(0)
  await expect(editor).not.toHaveClass(/theme--dark/)
  await chooseTheme(page, "Dark")
  await expect(editor).toHaveClass(/theme--dark/)
  // Longer than the autosave and local recovery delays.
  await page.waitForTimeout(3000)
  expect(writes).toEqual([])
  expect(await statuses.jsonValue()).toEqual([])
  expect(await stored()).toEqual(before)
  expect(
    await page.evaluate(
      (key) => localStorage.getItem(key),
      `drawspace:recovery:${id}`,
    ),
  ).toBeNull()

  // Someone else opening the shared link gets their own theme.
  const share = await (
    await page.request.post(`/api/drawings/${id}/shares`, {
      headers,
      data: { expiresInDays: 7 },
    })
  ).json()
  const visitor = await browser.newPage({ colorScheme: "light" })
  await visitor.goto(share.url)
  const shared = visitor.locator(".canvas-shell .excalidraw").first()
  await expect(shared).toBeVisible({ timeout: 60000 })
  await expect(shared).not.toHaveClass(/theme--dark/)
  await chooseTheme(visitor, "Dark")
  await expect(shared).toHaveClass(/theme--dark/)
  await visitor.close()

  // Exporting from dark mode still gives a light image.
  await page.getByRole("button", { name: "Download drawing" }).click()
  const downloading = page.waitForEvent("download")
  await page.getByRole("menuitem", { name: "Image (.png)" }).click()
  const png = await readFile(await (await downloading).path())
  expect(
    await cornerPixel(page, `data:image/png;base64,${png.toString("base64")}`),
  ).toEqual([255, 255, 255, 255])

  // Excalidraw's dark export option is off until someone picks it, and picking
  // it leaves the workspace preview light. Excalidraw doesn't offer it in WebKit.
  await page.getByTestId("main-menu-trigger").click()
  await page.getByTestId("image-export-button").click()
  const darkExport = page.locator('input[name="exportDarkModeSwitch"]')
  if (browserName === "webkit") {
    await expect(page.locator(".ImageExportModal")).toBeVisible()
    await expect(darkExport).toHaveCount(0)
  } else {
    await expect(darkExport).not.toBeChecked()
    await darkExport.locator("..").click()
    await expect(darkExport).toBeChecked()
  }
  await page.keyboard.press("Escape")
  await page.getByLabel("Drawing title").fill("Renamed in the dark")
  await expect
    .poll(async () => (await stored()).title, { timeout: 30000 })
    .toBe("Renamed in the dark")
  const after = await stored()
  // Excalidraw fills in the fields that this drawing was created without.
  expect(after.scene).toMatchObject(before.scene)
  expect(await cornerPixel(page, after.thumbnail)).toEqual([255, 255, 255, 255])
})
