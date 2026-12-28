import { expect, test, type Page } from "@playwright/test"

const origin = process.env.E2E_BASE_URL || "http://localhost:3000"
const headers = { Origin: origin }
const WIDTHS = [320, 360, 375, 390, 414, 768]
const LONG_NAME = "Donaudampfschifffahrtselektrizitaetenhauptbetriebswerkbau"

async function register(page: Page) {
  const registered = await page.request.post("/api/auth/register", {
    headers,
    data: {
      name: "Narrow Tester",
      email: `narrow-screen-tester-${Date.now()}@example.com`,
      password: "testing-a-strong-password",
    },
  })
  expect(registered.status()).toBe(201)
  const [workspace] = await (await page.request.get("/api/workspaces")).json()
  const renamed = await page.request.patch(`/api/workspaces/${workspace.id}`, {
    headers,
    data: { name: LONG_NAME },
  })
  expect(renamed.ok()).toBe(true)
  const created = await page.request.post("/api/drawings", {
    headers,
    data: { workspaceId: workspace.id, title: "Narrow sketch" },
  })
  expect(created.status()).toBe(201)
  const { id } = await created.json()
  const share = await page.request.post(`/api/drawings/${id}/shares`, {
    headers,
    data: { expiresInDays: 7 },
  })
  return {
    workspace: workspace.id as string,
    drawing: id as string,
    share: (await share.json()).url as string,
    cookies: await page.context().cookies(),
  }
}

// One account for all these tests, because the app limits sign-ups per hour.
let account: Awaited<ReturnType<typeof register>> | undefined
async function signIn(page: Page) {
  account ??= await register(page)
  await page.context().addCookies(account.cookies)
  return account
}

async function open(page: Page, path: string) {
  await page.goto(path)
  if (/\/(guest|share\/|app\/drawings\/)/.test(path))
    await expect(page.locator("canvas.interactive")).toBeVisible({
      timeout: 60000,
    })
  else await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
}

async function resize(page: Page, width: number) {
  await page.setViewportSize({ width, height: 844 })
  await page.waitForFunction((width) => window.innerWidth === width, width)
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  )
}

/** How far the page really moves when scrolled sideways. */
const sidewaysScroll = (page: Page) =>
  page.evaluate(() => {
    window.scrollTo(10000, 0)
    const moved = window.scrollX
    window.scrollTo(0, 0)
    return moved
  })

/** Our buttons, links and fields that reach past the edge of the screen. */
const cutOff = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("a, button, input")]
      .filter(
        (element) =>
          !element.closest(".excalidraw") &&
          element.checkVisibility() &&
          (element.getBoundingClientRect().left < -0.5 ||
            element.getBoundingClientRect().right >
              document.documentElement.clientWidth + 0.5),
      )
      .map((element) => element.outerHTML.slice(0, 120)),
  )

async function expectToFit(page: Page, paths: string[]) {
  for (const path of paths) {
    await open(page, path)
    for (const width of WIDTHS) {
      await resize(page, width)
      const label = `${path} at ${width} px`
      expect.soft(await sidewaysScroll(page), label).toBe(0)
      expect.soft(await cutOff(page), label).toEqual([])
    }
  }
}

test("the guest canvas buttons keep their names when only icons show", async ({
  page,
}) => {
  await open(page, "/guest")
  const signUp = page.locator('header a[href="/signup"]')
  const exporting = page.locator("header button[aria-haspopup]").last()
  for (const width of [...WIDTHS, 1280]) {
    await resize(page, width)
    await expect(signUp, `${width} px`).toHaveAccessibleName("Create account")
    await expect(exporting, `${width} px`).toHaveAccessibleName(
      "Export drawing",
    )
  }
  await expect(signUp).toHaveText("Create account")
  await expect(exporting).toHaveText("Export")
})

test("every control has a name on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { workspace, drawing, share } = await signIn(page)
  for (const path of [
    "/guest",
    share,
    "/login",
    "/app",
    `/app/workspaces/${workspace}/members`,
    "/app/settings",
    `/app/drawings/${drawing}`,
  ]) {
    await open(page, path)
    const controls = page.locator(
      "a:visible, button:visible, input:visible, [role=combobox]:visible",
    )
    await expect(controls.first()).toBeVisible()
    for (const control of await controls.all())
      if (!(await control.evaluate((node) => node.closest(".excalidraw"))))
        await expect(control, path).toHaveAccessibleName(/\S/)
  }
})

test("public pages don't scroll sideways on narrow screens", async ({
  page,
}) => {
  await expectToFit(page, [
    "/",
    "/login",
    "/signup",
    "/login/email",
    "/forgot-password",
    "/reset-password",
    "/auth/email/confirm",
    "/auth/discord/confirm",
    "/nope",
    "/guest",
  ])
})

test("signed-in pages and shared drawings don't scroll sideways on narrow screens", async ({
  page,
}) => {
  const { workspace, drawing, share } = await signIn(page)
  await expectToFit(page, [
    "/app",
    `/app?w=${workspace}&filter=favorites`,
    `/app/workspaces/${workspace}/members`,
    "/app/settings",
    `/app/drawings/${drawing}`,
    share,
  ])
})

test("long names stay inside the phone menu and dialogs", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 844 })
  const { workspace } = await signIn(page)
  await open(page, `/app/workspaces/${workspace}/members`)
  const dialog = page.getByRole("dialog")
  const tooWide = () =>
    dialog.evaluate((element) => {
      const edge = element.getBoundingClientRect().right
      return [...element.querySelectorAll("a, button, h2, p")]
        .filter((child) => child.getBoundingClientRect().right > edge)
        .map((child) => child.outerHTML.slice(0, 120))
    })
  await page.getByRole("button", { name: "Open navigation" }).click()
  await expect(dialog.getByText("Just want to doodle?")).toBeVisible()
  expect(await tooWide()).toEqual([])
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "Delete workspace" }).click()
  await expect(
    dialog.getByRole("heading", { name: `Delete ${LONG_NAME}?` }),
  ).toBeVisible()
  expect(await tooWide()).toEqual([])
})
