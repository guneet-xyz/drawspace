import { readFile } from "node:fs/promises"
import { expect, test, type Page } from "@playwright/test"

const origin = process.env.E2E_BASE_URL || "http://localhost:3000"
const headers = { Origin: origin }
const THEME_KEY = "drawspace:theme"
const DARK_BACKGROUND = "rgb(31, 28, 38)"

const html = (page: Page) => page.locator("html")
const themeButton = (page: Page) =>
  page.getByRole("button", { name: "Change theme" })

async function chooseTheme(page: Page, name: "System" | "Light" | "Dark") {
  await themeButton(page).click()
  await page.getByRole("menuitemradio", { name }).click()
  await expect(page.getByRole("menu")).toHaveCount(0)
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

test("switching theme never saves or changes a drawing, and previews and exports stay light", async ({
  page,
  browser,
}) => {
  const id = await createDrawing(page, "Theme safe sketch")
  const stored = async () =>
    (await page.request.get(`/api/drawings/${id}`)).json()
  await page.goto(`/app/drawings/${id}`)
  const editor = page.locator(".canvas-shell .excalidraw").first()
  await expect(editor).toBeVisible({ timeout: 60000 })
  // Opening a drawing that has content saves it once; let that finish first.
  await expect
    .poll(async () => (await stored()).thumbnail, { timeout: 30000 })
    .toBeTruthy()
  await expect(page.getByRole("status")).toContainText("All changes saved")
  const before = await stored()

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
  // it leaves the workspace preview light.
  await page.getByTestId("main-menu-trigger").click()
  await page.getByTestId("image-export-button").click()
  const darkExport = page.locator('input[name="exportDarkModeSwitch"]')
  await expect(darkExport).not.toBeChecked()
  await darkExport.locator("..").click()
  await expect(darkExport).toBeChecked()
  await page.keyboard.press("Escape")
  await page.getByLabel("Drawing title").fill("Renamed in the dark")
  await expect
    .poll(async () => (await stored()).title, { timeout: 30000 })
    .toBe("Renamed in the dark")
  const after = await stored()
  expect(after.scene).toEqual(before.scene)
  expect(await cornerPixel(page, after.thumbnail)).toEqual([255, 255, 255, 255])
})
