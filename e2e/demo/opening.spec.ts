import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { DEMO_DIST_DIR } from './paths.ts'

// Each screen in the navigation, with text that shows only once its data has arrived. Reached through
// the navigation, since loading an address afresh starts a new demo
const SCREENS = [
  { link: 'Accounts', anchor: 'My accounts' },
  { link: 'Transactions', anchor: 'Transactions' },
  { link: 'Budgets', anchor: 'Budgets' },
  { link: 'Insights', anchor: 'Cash Flow' },
  { link: 'Settings', anchor: 'Profile' },
  { link: 'Dashboard', anchor: 'Net worth' },
]

// How long the demo may take to show the dashboard with its figures on a later visit, once its files
// are in the browser's cache. A first visit adds the download. The demo aims for 15 seconds on a
// laptop, and takes about 7. A shared runner takes about twice as long again with a trace recording,
// so this limit catches a startup that has grown, not one slow run
const STARTUP_LIMIT_MS = 30_000

/** Every file the build holds, as the path a browser asks for it by */
async function listBuiltFiles(): Promise<Set<string>> {
  const entries = await readdir(DEMO_DIST_DIR, { recursive: true, withFileTypes: true })
  return new Set(
    entries
      .filter((entry) => entry.isFile())
      .map((entry) => `/${path.relative(DEMO_DIST_DIR, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')}`),
  )
}

/**
 * Records what the page and its worker ask the network for, and what they log as an error. A request
 * the content security policy blocks never reaches the network, so it shows only as an error
 */
function watchPage(page: Page): { requests: URL[]; errors: string[] } {
  const watched = { requests: [] as URL[], errors: [] as string[] }
  page.context().on('request', (request) => {
    const url = new URL(request.url())
    if (url.protocol === 'data:' || url.protocol === 'blob:') return
    watched.requests.push(url)
  })
  page.on('console', (message) => {
    if (message.type() === 'error') watched.errors.push(message.text())
  })
  page.on('pageerror', (error) => watched.errors.push(error.message))
  return watched
}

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

test('shows the loading screen, then opens signed in on the dashboard with every screen loading from the page', async ({ page, baseURL }) => {
  const builtFiles = await listBuiltFiles()
  const watched = watchPage(page)

  await page.goto('/')
  await expect(page.getByRole('progressbar', { name: 'Starting the demo' })).toBeVisible()
  await waitForDashboard(page)
  await expect(page).toHaveURL(`${baseURL}/`)

  for (const { link, anchor } of SCREENS) {
    await openFromNavigation(page, link)
    await expect(page.getByText(anchor).filter({ visible: true }).first()).toBeVisible()
    await expect(page.locator('[aria-label^="Loading"]')).toHaveCount(0)
  }

  // Nothing leaves the page: every request is for one of the build's own files, the page itself
  // included
  const origin = new URL(baseURL ?? '').origin
  builtFiles.add('/')
  expect(watched.requests.filter((url) => url.origin !== origin || !builtFiles.has(url.pathname)).map(String)).toEqual([])
  expect(watched.errors).toEqual([])
})

test('shows the dashboard soon after a later visit starts', async ({ page }) => {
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

  await firstName.fill('Visitor')
  await page.getByRole('button', { name: 'Save' }).first().click()
  await expect(page.getByText('Visitor').filter({ visible: true }).first()).toBeVisible()

  // Away and back through the app. The settings screen asks the server again
  await openFromNavigation(page, 'Dashboard')
  await waitForDashboard(page)
  await openFromNavigation(page, 'Settings')
  await expect(page.getByLabel('First name')).toHaveValue('Visitor')
})

test('opens again on the dashboard when the visitor signs out, without the sign-in page', async ({ page }) => {
  const addresses: string[] = []
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) addresses.push(new URL(frame.url()).pathname)
  })
  await page.goto('/settings')
  await expect(page.getByLabel('First name')).toHaveValue('Demo', { timeout: 60_000 })

  const menu = page.getByRole('button', { name: /menu/i })
  if (await menu.isVisible()) await menu.click()
  await page.getByRole('button', { name: 'Log out' }).filter({ visible: true }).first().click()

  await expect(page).toHaveURL(/\/$/)
  await waitForDashboard(page)
  expect(addresses).not.toContain('/login')
})
