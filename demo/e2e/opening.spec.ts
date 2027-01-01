import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { DEMO_DIST_DIR } from './paths.ts'
import { waitForScreen, watchPage } from './watch.ts'

// The checks tagged @every-size run on a phone too. They open screens through the navigation, and the
// navigation differs between the desktop and a phone. The rest run on the desktop only, since nothing
// in them depends on the size

// Each screen in the navigation, with something only the server's data puts on it. Reached through
// the navigation, since loading an address afresh starts a new demo
const SCREENS: { link: string; section?: string; shows: (page: Page) => Locator }[] = [
  { link: 'Accounts', shows: (page) => page.getByText('RRSP Investments') },
  { link: 'Transactions', shows: (page) => page.locator('[data-testid^="transaction-row-"]') },
  { link: 'Budgets', shows: (page) => page.getByText('Monthly Groceries') },
  { link: 'Insights', shows: (page) => page.getByText(/^\$[\d,]+\.\d\d$/) },
  // On a phone, Settings opens on a list of its sections, so one is opened to reach the data
  { link: 'Settings', section: 'Profile', shows: (page) => page.getByLabel('First name') },
  { link: 'Dashboard', shows: (page) => page.getByText(/^\$[\d,]+\.\d\d$/) },
]

// How long the demo may take to show the dashboard with its figures once a reload starts. The demo
// aims for 15 seconds on a laptop. It takes about 7 to start, and the loading bar adds a few more,
// since its lighter fill plays at least twice on each step the bar shows. A shared runner takes about
// twice as long again with a trace recording, so this limit catches a startup that has grown, not one
// slow run
const STARTUP_LIMIT_MS = 30_000

/** Waits for the dashboard to show its net worth figure, in Canadian dollars as the browser's locale writes them */
async function waitForDashboard(page: Page): Promise<void> {
  await expect(page.getByText(/^\$[\d,]+\.\d\d$/).first()).toBeVisible({ timeout: 60_000 })
}

/** Opens a screen from the navigation, at a phone's width from its menu */
async function openFromNavigation(page: Page, name: string): Promise<void> {
  const menu = page.getByRole('button', { name: /menu/i })
  if (await menu.isVisible()) await menu.click()
  await page.getByRole('link', { name, exact: true }).filter({ visible: true }).first().click()
}

/**
 * Opens a section of Settings, at a phone's width from the list of sections Settings opens on. On the
 * desktop the first sections are already open, so there is nothing to press
 */
async function openSettingsSection(page: Page, name: string): Promise<void> {
  const list = page.getByRole('navigation', { name: 'Settings sections' })
  const tabs = page.getByRole('navigation', { name: 'Settings groups' })
  await expect(list.or(tabs)).toBeVisible({ timeout: 60_000 })
  if (await list.isVisible()) await list.getByRole('button', { name, exact: true }).click()
}

test('shows the loading screen, then opens signed in on the dashboard with every screen loading from the page', { tag: '@every-size' }, async ({ page, baseURL }) => {
  const checkPage = watchPage(page)

  await page.goto('/')
  await expect(page.getByRole('progressbar', { name: 'Starting the demo' })).toBeVisible()
  await waitForDashboard(page)
  await expect(page).toHaveURL(`${baseURL}/`)

  for (const { link, section, shows } of SCREENS) {
    await openFromNavigation(page, link)
    if (section) await openSettingsSection(page, section)
    await expect(shows(page).filter({ visible: true }).first()).toBeVisible()
    await waitForScreen(page)
  }

  // Nothing leaves the page: every request is for one of the build's own files
  await checkPage(baseURL)
})

test('sets the brand over the loading bar halfway between centring its edges and its word', { tag: '@every-size' }, async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('progressbar', { name: 'Starting the demo' })).toBeVisible()

  // The logo picture has clear space at its sides, so its drawn edge is found from its opaque pixels
  const { edges, word } = await page.evaluate(async () => {
    const logo = document.querySelector('main img') as HTMLImageElement
    await logo.decode()
    const canvas = document.createElement('canvas')
    canvas.width = logo.naturalWidth
    canvas.height = logo.naturalHeight
    const context = canvas.getContext('2d')!
    context.drawImage(logo, 0, 0)
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
    let firstColumn = canvas.width
    for (let y = 0; y < canvas.height; y += 1) {
      for (let x = 0; x < firstColumn; x += 1) if (pixels[(y * canvas.width + x) * 4 + 3] > 16) firstColumn = x
    }
    const logoBox = logo.getBoundingClientRect()
    const left = logoBox.left + (firstColumn / canvas.width) * logoBox.width
    const name = document.createRange()
    name.selectNodeContents(document.querySelector('main h1')!)
    const nameBox = name.getBoundingClientRect()
    const bar = document.querySelector('[role="progressbar"]')!.getBoundingClientRect()
    const barCentre = (bar.left + bar.right) / 2
    return { edges: (left + nameBox.right) / 2 - barCentre, word: (nameBox.left + nameBox.right) / 2 - barCentre }
  })

  // The drawn edges sit left of the bar's centre by as much as the word sits right of it
  expect(Math.abs(edges + word)).toBeLessThanOrEqual(2)
  expect(edges).toBeLessThan(0)
})

test('shows a lighter fill on the bar while a step runs, unless the visitor asks for reduced motion', async ({ page }) => {
  // The manifest never arrives, so the screen stays on its first step
  await page.route('**/runtime/manifest.json', () => {})
  await page.goto('/')
  const bar = page.getByRole('progressbar', { name: 'Starting the demo' })
  await expect(bar).toHaveAttribute('aria-valuenow', '0')

  const stepFill = page.getByTestId('loading-step-fill')
  await expect(stepFill).toBeVisible()

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(stepFill).toBeHidden()
})

/** Holds the start on its third step, and gives a promise that resolves once the start is there */
async function holdOnThirdStep(page: Page): Promise<{ reached: Promise<void> }> {
  let resolve: () => void
  const reached = new Promise<void>((done) => (resolve = done))
  await page.context().route('**/runtime/pyodide/*.whl', () => resolve())
  return { reached }
}

/** Holds the lighter fill's animation at a time into it */
async function holdFillAt(page: Page, ms: number): Promise<void> {
  await page.getByTestId('loading-step-fill').evaluate((element, at) => {
    const [animation] = element.getAnimations()
    animation.pause()
    animation.currentTime = at
  }, ms)
}

/**
 * Opens the demo with the page's clock held and the start waiting, and gives a function that lets the
 * start go and waits for its third step
 */
async function openBeforeTheStart(page: Page): Promise<() => Promise<void>> {
  await page.clock.install()
  await page.clock.pauseAt(Date.now() + 60_000)
  let release: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/runtime/manifest.json', async (route) => {
    await held
    await route.continue()
  })
  const thirdStep = await holdOnThirdStep(page)
  await page.goto('/')
  return async () => {
    release()
    await thirdStep.reached
  }
}

// The lighter fill's cycle is 1.5 seconds, and the bar keeps a step for two of them at least
for (const { title, reachedAt, stillHeldAt, movesAt } of [
  { title: 'keeps a step on the loading bar until its lighter fill has played twice', reachedAt: 500, stillHeldAt: 2900, movesAt: 3000 },
  { title: 'keeps a step on the loading bar until a later cycle of its lighter fill ends', reachedAt: 3500, stillHeldAt: 4400, movesAt: 4500 },
]) {
  test(title, async ({ page }) => {
    const startToThirdStep = await openBeforeTheStart(page)
    const bar = page.getByRole('progressbar', { name: 'Starting the demo' })

    // The start moves on two steps while the first step's fill is at this time
    await holdFillAt(page, reachedAt)
    await startToThirdStep()

    // The page's held clock runs its timers only here, for long enough that a screen moving early is caught
    await holdFillAt(page, stillHeldAt)
    await page.clock.runFor(2000)
    await expect(bar).toHaveAttribute('aria-valuenow', '0')

    await holdFillAt(page, movesAt)
    await page.clock.runFor(2000)
    await expect(bar).toHaveAttribute('aria-valuenow', '40')
  })
}

test('moves the loading bar on when reduced motion is turned on while it waits', async ({ page }) => {
  const startToThirdStep = await openBeforeTheStart(page)
  await holdFillAt(page, 500)
  await startToThirdStep()
  const bar = page.getByRole('progressbar', { name: 'Starting the demo' })
  await expect(bar).toHaveAttribute('aria-valuenow', '0')

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.clock.runFor(4000)
  await expect(bar).toHaveAttribute('aria-valuenow', '40')
})

test('moves the loading bar on at once with reduced motion, having no cycle to wait for', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.clock.install()
  await page.clock.pauseAt(Date.now() + 60_000)
  const thirdStep = await holdOnThirdStep(page)
  await page.goto('/')
  await thirdStep.reached

  // The page's held clock moves on 10ms a look, so the looks never add up to a cycle and only a screen
  // that doesn't wait gets to the third step
  const bar = page.getByRole('progressbar', { name: 'Starting the demo' })
  await expect
    .poll(
      async () => {
        await page.clock.runFor(10)
        return bar.getAttribute('aria-valuenow')
      },
      { intervals: [100], timeout: 10_000 },
    )
    .toBe('40')
})

test('closes the loading screen only after its last step has had two whole cycles', async ({ page }) => {
  // Records each value the bar shows and the time of each change, its removal too
  await page.addInitScript(() => {
    const seen: { value: string | null; at: number }[] = []
    Object.assign(window, { demoBarValues: seen })
    new MutationObserver(() => {
      const value = document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow') ?? null
      if (value !== (seen.at(-1)?.value ?? null)) seen.push({ value, at: performance.now() })
    }).observe(document, { subtree: true, childList: true, attributeFilter: ['aria-valuenow'] })
  })
  await page.goto('/')
  await waitForDashboard(page)
  const seen = await page.evaluate(
    () => (window as unknown as { demoBarValues: { value: string | null; at: number }[] }).demoBarValues,
  )

  // The bar goes only after its last step, the sign-in
  const [lastStep, removal] = seen.slice(-2)
  expect([lastStep.value, removal.value]).toEqual(['80', null])

  // Two cycles are 3 seconds, less a little for the browser's timing
  expect(removal.at - lastStep.at).toBeGreaterThanOrEqual(2950)
})

test('opens on the day its data ends, wherever the visitor is', async ({ page }) => {
  const manifest = JSON.parse(await readFile(path.join(DEMO_DIST_DIR, 'runtime', 'manifest.json'), 'utf8')) as { day: string }
  await page.goto('/')
  await waitForDashboard(page)

  // The app counts days in the demo user's own timezone, as its profile gives it
  const today = await page.evaluate(() => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' }))
  expect(today).toBe(manifest.day)

  // Every row the data holds is dated on or before that day, so none waits as upcoming. The list's own
  // rows settle first, so the count is read from a loaded list
  await openFromNavigation(page, 'Transactions')
  await expect(page.locator('[data-testid^="transaction-row-"]').first()).toBeVisible()
  await expect(page.locator('[aria-busy="false"]:has([data-testid^="transaction-row-"])').last()).toBeVisible()
  await expect(page.getByRole('button', { name: /Upcoming/ })).toHaveCount(0)
})

test('shows the dashboard soon after a reload starts', async ({ page }) => {
  await page.goto('/')
  await waitForDashboard(page)

  const started = Date.now()
  await page.reload()
  await waitForDashboard(page)
  expect(Date.now() - started).toBeLessThan(STARTUP_LIMIT_MS)
})

test('saves a change as a server would, until the page closes', async ({ page }) => {
  await page.goto('/settings')
  const firstName = page.getByLabel('First name')
  await expect(firstName).toHaveValue('Demo', { timeout: 60_000 })

  // The app's sign-in travels with each of its requests, so the check notes it to ask the server itself
  await page.evaluate(() => {
    const appFetch = window.fetch
    window.fetch = (input, init) => {
      const signIn = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get('Authorization')
      if (signIn) Object.assign(window, { demoSignIn: signIn })
      return appFetch(input, init)
    }
  })
  await firstName.fill('Visitor')
  await page.getByRole('button', { name: 'Save' }).first().click()
  await expect(page.getByText('Visitor').filter({ visible: true }).first()).toBeVisible()

  // The server holds the change: asked directly, past the app's own copy of the data
  const saved = await page.evaluate(async () => {
    const signIn = (window as unknown as { demoSignIn: string }).demoSignIn
    const answer = await fetch('/api/me', { headers: { Authorization: signIn } })
    return ((await answer.json()) as { first_name: string }).first_name
  })
  expect(saved).toBe('Visitor')

  // Away and back through the app
  await openFromNavigation(page, 'Dashboard')
  await waitForDashboard(page)
  await openFromNavigation(page, 'Settings')
  await expect(page.getByLabel('First name')).toHaveValue('Visitor')
})

test('names the visitor a demo account, and opens again on the dashboard when they sign out, without the sign-in page', { tag: '@every-size' }, async ({ page }) => {
  const addresses: string[] = []
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) addresses.push(new URL(frame.url()).pathname)
  })
  await page.goto('/settings')
  await openSettingsSection(page, 'Profile')
  await expect(page.getByLabel('First name')).toHaveValue('Demo')

  const menu = page.getByRole('button', { name: /menu/i })
  if (await menu.isVisible()) await menu.click()
  await expect(page.getByText('Demo account', { exact: true }).filter({ visible: true })).toBeVisible()
  await page.getByRole('button', { name: 'Log out' }).filter({ visible: true }).first().click()

  await expect(page).toHaveURL(/\/$/)
  await waitForDashboard(page)
  expect(addresses).not.toContain('/login')
})
