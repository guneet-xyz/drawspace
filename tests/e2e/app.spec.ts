import { createServer } from "node:http"
import { expect, test, type APIRequestContext } from "@playwright/test"

const origin = process.env.E2E_BASE_URL || "http://localhost:3000"
const headers = { Origin: origin }
const password = "testing-a-strong-password"

test("favicon and web manifest metadata and static assets are served cleanly", async ({
  page,
}) => {
  await page.goto("/")
  await expect(page.locator('head link[rel="icon"]')).not.toHaveCount(0)
  await expect(
    page.locator('head link[rel="icon"][href="/favicon.svg"]'),
  ).toHaveAttribute("type", "image/svg+xml")
  await expect(
    page.locator('head link[rel="icon"][href="/favicon.ico"]'),
  ).toHaveCount(1)
  await expect(
    page.locator(
      'head link[rel="apple-touch-icon"][href="/apple-touch-icon.png"]',
    ),
  ).toHaveCount(1)
  await expect(
    page.locator('head link[rel="manifest"][href="/site.webmanifest"]'),
  ).toHaveCount(1)
  await expect(page.locator('head meta[name="theme-color"]')).toHaveAttribute(
    "content",
    "#6960d7",
  )

  const iconChecks: Array<[string, RegExp]> = [
    ["/favicon.ico", /image\/(x-icon|vnd\.microsoft\.icon)/i],
    ["/favicon.svg", /image\/svg\+xml/i],
    ["/favicon-16.png", /image\/png/i],
    ["/favicon-32.png", /image\/png/i],
    ["/apple-touch-icon.png", /image\/png/i],
  ]
  for (const [assetPath, expectedType] of iconChecks) {
    const response = await page.request.get(assetPath)
    expect(response.status(), assetPath).toBe(200)
    expect(response.headers()["content-type"], assetPath).toMatch(expectedType)
    expect((await response.body()).byteLength, assetPath).toBeGreaterThan(0)
  }

  const manifestResponse = await page.request.get("/site.webmanifest")
  expect(manifestResponse.status()).toBe(200)
  expect(manifestResponse.headers()["content-type"]).toMatch(
    /application\/(manifest\+)?json/i,
  )
  const manifestBody = await manifestResponse.text()
  expect(manifestBody.length).toBeGreaterThan(0)
  const manifest = JSON.parse(manifestBody) as {
    name: string
    short_name: string
    start_url: string
    display: string
    theme_color: string
    background_color: string
    icons: Array<{ src: string; sizes: string; type: string }>
  }
  expect(manifest.name).toBe("Drawspace")
  expect(manifest.short_name).toBe("Drawspace")
  expect(manifest.start_url).toBe("/")
  expect(manifest.display).toBe("standalone")
  expect(manifest.theme_color).toBe("#6960d7")
  expect(manifest.background_color).toBe("#fbfaf8")
  expect(manifest.icons.length).toBeGreaterThan(0)
  for (const icon of manifest.icons) {
    const iconResponse = await page.request.get(icon.src)
    expect(iconResponse.status(), icon.src).toBe(200)
    expect(iconResponse.headers()["content-type"], icon.src).toMatch(
      /image\/png/i,
    )
    expect((await iconResponse.body()).byteLength, icon.src).toBeGreaterThan(0)
  }
})

test("in-app brand logo renders the Bezier Anchor Monogram cleanly", async ({
  page,
}) => {
  await page.goto("/")
  const logo = page.getByRole("link", { name: "Drawspace home" })
  await expect(logo).toBeVisible()
  await expect(logo).toContainText("drawspace.")

  const mark = logo.locator('svg[aria-hidden="true"]')
  await expect(mark).toBeVisible()
  await expect(mark).toHaveAttribute("viewBox", "2 2 60 60")
  await expect(mark.locator('rect[fill="#5149ae"]')).toHaveCount(1)
  await expect(mark.locator('rect[fill="#6960d7"]')).toHaveCount(1)
  await expect(mark.locator('path[stroke="#fbfaf8"]')).toHaveCount(1)
  await expect(mark.locator('circle[fill="#e4dffc"]')).toHaveCount(1)

  const box = await mark.boundingBox()
  expect(box?.width).toBeCloseTo(32, 0)
  expect(box?.height).toBeCloseTo(32, 0)
})

test("Discord login is opt-in, starts a full-page OAuth flow, and reports safe errors", async ({
  page,
}) => {
  await page.goto("/login?discord_error=denied")
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "cancelled",
  )
  const start = await page.request.get("/api/auth/discord", { maxRedirects: 0 })
  expect(start.status()).toBe(303)
  const target = new URL(start.headers().location)
  const enabled = target.origin === "https://discord.com"
  await expect(
    page.getByRole("button", { name: "Continue with Discord" }),
  ).toHaveCount(enabled ? 1 : 0)
  if (enabled) {
    expect(target.searchParams.get("redirect_uri")).toBe(
      `${origin}/api/auth/discord/callback`,
    )
    expect(target.searchParams.get("code_challenge_method")).toBe("S256")
    expect(target.searchParams.has("client_secret")).toBe(false)
    expect(start.headers()["cache-control"]).toBe("no-store")
    const invalid = await page.request.get(
      "/api/auth/discord/callback?state=invalid&code=invalid",
      { maxRedirects: 0 },
    )
    expect(invalid.headers().location).toBe(
      `${origin}/login?discord_error=state`,
    )
    await page.goto(invalid.headers().location)
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      "expired",
    )
  } else {
    expect(target.pathname).toBe("/login")
    expect(target.searchParams.get("discord_error")).toBe("disabled")
  }
  await page.goto("/signup")
  await expect(
    page.getByRole("button", { name: "Continue with Discord" }),
  ).toHaveCount(enabled ? 1 : 0)
  await page.goto("/login?discord_error=untrusted-provider-message")
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0)
  await page.goto("/login?discord_email=sent")
  await expect(page.getByRole("status")).toContainText("Check your email")
  await page.goto("/auth/discord/confirm?token=invalid")
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "invalid, expired",
  )
  await expect(
    page.getByRole("button", { name: "Connect Discord" }),
  ).toHaveCount(0)
  const forged = await page.request.post("/api/auth/discord/confirm", {
    headers: { Origin: "https://attacker.example" },
    form: { token: "a".repeat(43) },
    maxRedirects: 0,
  })
  expect(forged.status()).toBe(403)
})

async function register(
  request: APIRequestContext,
  name: string,
  email: string,
) {
  const response = await request.post("/api/auth/register", {
    headers,
    data: { name, email, password },
  })
  expect(response.status()).toBe(201)
  return response.json()
}

test("accounts, tenant isolation, RBAC, saving, concurrency, sharing and revocation", async ({
  playwright,
}) => {
  const stamp = `${Date.now()}`
  const owner = await playwright.request.newContext({ baseURL: origin })
  const viewer = await playwright.request.newContext({ baseURL: origin })
  const outsider = await playwright.request.newContext({ baseURL: origin })
  const anonymous = await playwright.request.newContext({ baseURL: origin })
  const ownerUser = await register(owner, "Owner", `owner-${stamp}@example.com`)
  const viewerUser = await register(
    viewer,
    "Viewer",
    `viewer-${stamp}@example.com`,
  )
  const outsiderUser = await register(
    outsider,
    "Outsider",
    `outsider-${stamp}@example.com`,
  )
  const [workspace] = await (await owner.get("/api/workspaces")).json()
  expect(
    (
      await owner.post(`/api/workspaces/${workspace.id}/members`, {
        headers,
        data: { email: viewerUser.email, role: "viewer" },
      })
    ).status(),
  ).toBe(201)
  const created = await owner.post("/api/drawings", {
    headers,
    data: { workspaceId: workspace.id, title: "Architecture sketch" },
  })
  const { id } = await created.json()
  expect(created.status()).toBe(201)
  expect((await outsider.get(`/api/drawings/${id}`)).status()).toBe(404)
  expect((await anonymous.get(`/api/drawings/${id}`)).status()).toBe(401)
  expect((await viewer.get(`/api/drawings/${id}`)).status()).toBe(200)
  expect(
    (
      await viewer.patch(`/api/drawings/${id}`, {
        headers,
        data: { version: 1, title: "Nope" },
      })
    ).status(),
  ).toBe(403)
  expect(
    (await viewer.delete(`/api/drawings/${id}`, { headers })).status(),
  ).toBe(403)
  expect(
    (
      await viewer.post(`/api/drawings/${id}/shares`, {
        headers,
        data: { expiresInDays: 7 },
      })
    ).status(),
  ).toBe(403)
  expect(
    (
      await owner.patch(`/api/drawings/${id}`, {
        headers: { Origin: "https://evil.example" },
        data: { version: 1, title: "CSRF" },
      })
    ).status(),
  ).toBe(403)
  const scene = {
    elements: [],
    appState: { viewBackgroundColor: "#fff" },
    files: {
      image: {
        id: "image",
        mimeType: "image/png",
        dataURL: "data:image/png;base64,aGVsbG8=",
        created: 1,
      },
    },
  }
  const saved = await owner.patch(`/api/drawings/${id}`, {
    headers,
    data: { version: 1, title: "Saved sketch", scene },
  })
  expect(saved.status()).toBe(200)
  expect((await saved.json()).version).toBe(2)
  expect(
    (await (await owner.get(`/api/drawings/${id}`)).json()).scene.files.image
      .dataURL,
  ).toBe(scene.files.image.dataURL)
  expect(
    (
      await owner.patch(`/api/drawings/${id}`, {
        headers,
        data: { version: 1, title: "Stale tab" },
      })
    ).status(),
  ).toBe(409)
  const shared = await owner.post(`/api/drawings/${id}/shares`, {
    headers,
    data: { expiresInDays: 7 },
  })
  expect(shared.status()).toBe(201)
  const share = await shared.json()
  expect((await anonymous.get(share.url)).status()).toBe(200)
  const shareListing = await (
    await owner.get(`/api/drawings/${id}/shares`)
  ).json()
  expect(shareListing[0]).not.toHaveProperty("token_hash")
  expect(
    (
      await owner.delete(`/api/drawings/${id}/shares/${share.id}`, { headers })
    ).status(),
  ).toBe(200)
  expect((await anonymous.get(share.url)).status()).toBe(404)
  expect(
    (
      await owner.patch(
        `/api/workspaces/${workspace.id}/members/${viewerUser.id}`,
        { headers, data: { role: "editor" } },
      )
    ).status(),
  ).toBe(200)
  expect(
    (
      await viewer.patch(`/api/drawings/${id}`, {
        headers,
        data: { version: 2, title: "Editor works" },
      })
    ).status(),
  ).toBe(200)
  expect(
    (
      await viewer.delete(`/api/workspaces/${workspace.id}`, { headers })
    ).status(),
  ).toBe(403)
  expect(
    (
      await owner.delete(
        `/api/workspaces/${workspace.id}/members/${ownerUser.id}`,
        { headers },
      )
    ).status(),
  ).toBe(403)
  expect(
    (
      await owner.patch(
        `/api/workspaces/${workspace.id}/members/${viewerUser.id}`,
        { headers, data: { role: "owner" } },
      )
    ).status(),
  ).toBe(400)
  expect(
    (
      await owner.patch(
        `/api/workspaces/${workspace.id}/members/${viewerUser.id}`,
        { headers, data: { role: "admin" } },
      )
    ).status(),
  ).toBe(200)
  expect(
    (
      await viewer.patch(
        `/api/workspaces/${workspace.id}/members/${viewerUser.id}`,
        { headers, data: { role: "viewer" } },
      )
    ).status(),
  ).toBe(403)
  expect(
    (
      await viewer.delete(
        `/api/workspaces/${workspace.id}/members/${ownerUser.id}`,
        { headers },
      )
    ).status(),
  ).toBe(403)
  expect(
    (
      await viewer.post(`/api/workspaces/${workspace.id}/members`, {
        headers,
        data: { email: outsiderUser.email, role: "admin" },
      })
    ).status(),
  ).toBe(403)
  expect(
    (
      await viewer.post(`/api/workspaces/${workspace.id}/members`, {
        headers,
        data: { email: outsiderUser.email, role: "editor" },
      })
    ).status(),
  ).toBe(201)
  expect(
    (
      await viewer.patch(
        `/api/workspaces/${workspace.id}/members/${outsiderUser.id}`,
        { headers, data: { role: "viewer" } },
      )
    ).status(),
  ).toBe(200)
  expect(
    (
      await owner.delete(
        `/api/workspaces/${workspace.id}/members/${viewerUser.id}`,
        { headers },
      )
    ).status(),
  ).toBe(200)
  expect((await viewer.get(`/api/drawings/${id}`)).status()).toBe(404)
  expect(
    (await owner.post("/api/auth/logout", { headers, data: {} })).status(),
  ).toBe(200)
  expect((await owner.get("/api/workspaces")).status()).toBe(401)
  expect(
    (
      await owner.post("/api/auth/login", {
        headers,
        data: { email: ownerUser.email, password: "incorrect-password" },
      })
    ).status(),
  ).toBe(401)
  expect(
    (
      await owner.post("/api/auth/login", {
        headers,
        data: { email: ownerUser.email, password },
      })
    ).status(),
  ).toBe(200)
  const oldSession = await playwright.request.newContext({
    baseURL: origin,
    storageState: await owner.storageState(),
  })
  expect(
    (
      await owner.patch("/api/account", {
        headers,
        data: { name: "Updated Owner" },
      })
    ).status(),
  ).toBe(200)
  const newPassword = "a-different-strong-password"
  expect(
    (
      await owner.post("/api/account/password", {
        headers,
        data: { currentPassword: password, password: newPassword },
      })
    ).status(),
  ).toBe(200)
  expect((await oldSession.get("/api/workspaces")).status()).toBe(401)
  expect((await owner.get("/api/workspaces")).status()).toBe(200)
  expect(
    (
      await anonymous.post("/api/auth/login", {
        headers,
        data: { email: ownerUser.email, password: newPassword },
      })
    ).status(),
  ).toBe(200)
  await oldSession.dispose()
  await Promise.all([
    owner.dispose(),
    viewer.dispose(),
    outsider.dispose(),
    anonymous.dispose(),
  ])
})

test("signup UI and drawing editor save a renamed template", async ({
  page,
}) => {
  await page.goto("/signup")
  await page.getByLabel("Your name", { exact: true }).fill("Creative Tester")
  await page
    .getByLabel("Email address")
    .fill(`browser-${Date.now()}@example.com`)
  await page.getByLabel("Password", { exact: true }).fill(password)
  await page
    .getByRole("button", { name: "Create account", exact: true })
    .click()
  await expect(
    page.getByRole("heading", { name: "Your ideas live here" }),
  ).toBeVisible()
  await page.getByRole("button", { name: "New drawing", exact: true }).click()
  await page
    .getByLabel("Drawing name", { exact: true })
    .fill("My browser sketch")
  await page.getByRole("button", { name: "Simple flow" }).click()
  await page
    .getByRole("button", { name: "Create drawing", exact: true })
    .click()
  await expect(page.locator(".excalidraw")).toBeVisible({ timeout: 60000 })
  await page.getByLabel("Drawing title").fill("Renamed browser sketch")
  await expect(page.getByRole("status")).toContainText("All changes saved", {
    timeout: 30000,
  })
  const drawingId = page.url().split("/").pop()
  const saved = await (
    await page.request.get(`/api/drawings/${drawingId}`)
  ).json()
  expect(saved.scene.elements.length).toBeGreaterThan(0)
  expect(saved.thumbnail).toMatch(/^data:image\/png;base64,/)
  await page.reload()
  await expect(page.getByLabel("Drawing title")).toHaveValue(
    "Renamed browser sketch",
  )
  const thumbnailResponsePromise = page.waitForResponse(
    (response) =>
      response.url().includes(`/api/drawings/${drawingId}/thumbnail?v=`) &&
      response.request().method() === "GET",
  )
  await page.getByRole("button", { name: "Back to drawings" }).click()
  await expect(
    page.getByRole("link", { name: "Renamed browser sketch", exact: true }),
  ).toBeVisible()
  const cardImg = page
    .getByRole("link", { name: "Open Renamed browser sketch" })
    .locator("img")
  await cardImg.scrollIntoViewIfNeeded()
  await expect(cardImg).toBeVisible()
  await expect(cardImg).toHaveAttribute(
    "src",
    new RegExp(`^/api/drawings/${drawingId}/thumbnail\\?v=\\d+$`),
  )
  const thumbnailResponse = await thumbnailResponsePromise
  expect(thumbnailResponse.status()).toBe(200)
  expect(thumbnailResponse.headers()["content-type"]).toContain("image/png")
  await expect
    .poll(() =>
      cardImg.evaluate(
        (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
      ),
    )
    .toBe(true)
})

test("guest canvas persists locally without a session", async ({ page }) => {
  await page.goto("/guest")
  await expect(page.locator(".excalidraw")).toBeVisible({ timeout: 60000 })
  await page.getByLabel("Drawing title").fill("A browser-only idea")
  const canvas = page.locator("canvas.interactive")
  await canvas.click({ position: { x: 350, y: 180 } })
  await page.keyboard.press("r")
  const bounds = (await canvas.boundingBox())!
  await page.mouse.move(bounds.x + 350, bounds.y + 180)
  await page.mouse.down()
  await page.mouse.move(bounds.x + 500, bounds.y + 280, { steps: 8 })
  await page.mouse.up()
  await expect
    .poll(() =>
      page.evaluate(() =>
        JSON.parse(
          localStorage.getItem("drawspace:guest") || "{}",
        ).scene?.elements?.some(
          (e: { type: string }) => e.type === "rectangle",
        ),
      ),
    )
    .toBe(true)
  await expect(page.getByRole("status")).toContainText("Saved in browser")
  await page.reload()
  await expect(page.getByLabel("Drawing title")).toHaveValue(
    "A browser-only idea",
  )
  expect(
    (await page.context().cookies()).some(
      (cookie) => cookie.name === "drawspace_session",
    ),
  ).toBe(false)
  await page.getByRole("link", { name: "Create account", exact: true }).click()
  await page.getByLabel("Your name", { exact: true }).fill("Guest Importer")
  await page
    .getByLabel("Email address")
    .fill(`guest-import-${Date.now()}@example.com`)
  await page.getByLabel("Password", { exact: true }).fill(password)
  await page
    .getByRole("button", { name: "Create account", exact: true })
    .click()
  await page.getByRole("button", { name: "Save guest sketch" }).click()
  await expect(page.getByLabel("Drawing title")).toHaveValue(
    "A browser-only idea",
  )
  await expect(page.getByRole("status")).toContainText("All changes saved")
  const id = page.url().split("/").pop()
  const saved = await (await page.request.get(`/api/drawings/${id}`)).json()
  expect(
    saved.scene.elements.some((e: { type: string }) => e.type === "rectangle"),
  ).toBe(true)
})

test("shared drawing opens as a read-only editor without signing in", async ({
  page,
  playwright,
}) => {
  const owner = await playwright.request.newContext({ baseURL: origin })
  await register(owner, "Sharing Tester", `sharing-${Date.now()}@example.com`)
  const [workspace] = await (await owner.get("/api/workspaces")).json()
  const { id } = await (
    await owner.post("/api/drawings", {
      headers,
      data: { workspaceId: workspace.id, title: "A public idea" },
    })
  ).json()
  const share = await (
    await owner.post(`/api/drawings/${id}/shares`, {
      headers,
      data: { expiresInDays: 7 },
    })
  ).json()
  await page.goto(share.url)
  await expect(page.locator(".excalidraw")).toBeVisible()
  await expect(page.getByText("View only", { exact: true })).toBeVisible()
  await expect(
    page.getByRole("heading", { name: "A public idea" }),
  ).toBeVisible()
  await expect(page.getByLabel("Drawing title")).toHaveCount(0)
  await expect(
    page.getByRole("button", { name: "Share", exact: true }),
  ).toHaveCount(0)
  await owner.dispose()
})

test("forgot password and email sign-in links work end to end", async ({
  page,
  playwright,
}) => {
  await page.goto("/reset-password?token=invalid")
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "invalid, expired",
  )
  await page.goto("/auth/email/confirm?token=invalid")
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "invalid, expired",
  )
  await page.goto("/login")
  const forgot = page.getByRole("link", { name: "Forgot password?" })
  if (!(await forgot.count())) {
    // Email delivery isn't configured for this server.
    await expect(
      page.getByRole("link", { name: "Email me a sign-in link" }),
    ).toHaveCount(0)
    await page.goto("/forgot-password")
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      "available on this instance",
    )
    return
  }

  // The server's SES endpoint (AWS_ENDPOINT_URL_SESV2) points at this fake.
  const emails: string[] = []
  const ses = createServer((req, res) => {
    let body = ""
    req.on("data", (chunk) => (body += chunk))
    req.on("end", () => {
      emails.push(JSON.parse(body).Content.Simple.Body.Text.Data)
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ MessageId: "e2e" }))
    })
  })
  await new Promise<void>((resolve) =>
    ses.listen(
      Number(process.env.E2E_FAKE_SES_PORT || 4599),
      "127.0.0.1",
      resolve,
    ),
  )
  try {
    const email = `email-links-${Date.now()}@example.com`
    const api = await playwright.request.newContext({ baseURL: origin })
    await register(api, "Email Links", email)
    const nextLink = async () => {
      await expect
        .poll(() => emails.length, { timeout: 20000 })
        .toBeGreaterThan(0)
      return emails.shift()!.match(/https?:\/\/\S+/)![0]
    }

    await forgot.click()
    await expect(
      page.getByRole("heading", { name: "Forgot your password?" }),
    ).toBeVisible()
    await page.getByLabel("Email address").fill(email)
    await page.getByRole("button", { name: "Send reset link" }).click()
    await expect(page.getByRole("status")).toContainText(
      "If an account exists",
      { timeout: 20000 },
    )
    await page.goto(await nextLink())
    await page.getByLabel("New password").fill("a-reset-strong-password")
    await page.getByRole("button", { name: "Set password and sign in" }).click()
    await expect(
      page.getByRole("heading", { name: "Your ideas live here" }),
    ).toBeVisible()
    expect(
      (
        await api.post("/api/auth/login", {
          headers,
          data: { email, password },
        })
      ).status(),
    ).toBe(401)

    await page.context().clearCookies()
    await page.goto("/login")
    await page.getByRole("link", { name: "Email me a sign-in link" }).click()
    await expect(
      page.getByRole("heading", { name: "Sign in with email" }),
    ).toBeVisible()
    await page.getByLabel("Email address").fill(email)
    await page.getByRole("button", { name: "Email me a sign-in link" }).click()
    await expect(page.getByRole("status")).toContainText(
      "If an account exists",
      { timeout: 20000 },
    )
    const link = await nextLink()
    await page.goto(link)
    // Already verified by the reset, so no first-verification options.
    await expect(page.getByRole("checkbox")).toHaveCount(0)
    await page.getByRole("button", { name: "Sign in", exact: true }).click()
    await expect(
      page.getByRole("heading", { name: "Your ideas live here" }),
    ).toBeVisible()
    await page.goto(link)
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      "invalid, expired",
    )
    await api.dispose()
  } finally {
    ses.close()
  }
})
