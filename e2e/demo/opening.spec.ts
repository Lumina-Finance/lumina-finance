import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { DEMO_DIST_DIR } from './paths.ts'

// What the demo logs for a request its recording holds no answer for
const UNRECORDED_WARNING = 'The demo has no recorded answer'

// What the demo answers a change with, wherever that change shows a refusal
const SAVE_REFUSAL = "The demo doesn't save changes."

// Each screen in the navigation, with text that shows only once its data has arrived
const SCREENS = [
  { route: '/', anchor: 'Net Worth' },
  { route: '/accounts', anchor: 'My accounts' },
  { route: '/transactions', anchor: 'Transactions' },
  { route: '/budgets', anchor: 'Budgets' },
  { route: '/insights', anchor: 'Cash Flow' },
  { route: '/settings', anchor: 'Profile' },
]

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
 * Records what the page asks the network for, what the demo says it lacks, and what it logs as an
 * error. A request the content security policy blocks never reaches the network, so it shows only as
 * an error
 */
function watchPage(page: Page): { requests: URL[]; documents: URL[]; unrecorded: string[]; errors: string[] } {
  const watched = { requests: [] as URL[], documents: [] as URL[], unrecorded: [] as string[], errors: [] as string[] }
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.protocol === 'data:' || url.protocol === 'blob:') return
    if (request.resourceType() === 'document') watched.documents.push(url)
    else watched.requests.push(url)
  })
  page.on('console', (message) => {
    if (message.text().includes(UNRECORDED_WARNING)) watched.unrecorded.push(message.text())
    if (message.type() === 'error') watched.errors.push(message.text())
  })
  page.on('pageerror', (error) => watched.errors.push(error.message))
  return watched
}

test('opens signed in on the demo data, and every screen loads from the page itself', async ({ page, baseURL }) => {
  const builtFiles = await listBuiltFiles()
  const watched = watchPage(page)

  await page.goto('/')
  await expect(page.getByText('Net Worth').filter({ visible: true }).first()).toBeVisible()
  await expect(page).toHaveURL(`${baseURL}/`)

  for (const { route, anchor } of SCREENS) {
    await page.goto(route)
    await expect(page.getByText(anchor).filter({ visible: true }).first()).toBeVisible()
    await expect(page.locator('[aria-label^="Loading"]')).toHaveCount(0)
  }

  // An account's own page. It draws the bank's logo
  await page.goto('/accounts')
  await page.getByRole('link', { name: 'Everyday Chequing' }).click()
  await expect(page.getByText('Current balance').filter({ visible: true }).first()).toBeVisible()
  await expect(page.locator('[aria-label^="Loading"]')).toHaveCount(0)

  // A transaction, opened from the list
  await page.goto('/transactions')
  await page.getByRole('button', { name: /^Edit transaction:/ }).first().click()
  await expect(page.getByRole('dialog')).toBeVisible()

  // A budget, opened from its card, scrolled to its history
  await page.goto('/budgets')
  await page.getByText('Fitness', { exact: true }).first().click()
  await page.getByRole('dialog').getByText('Historical utilization').scrollIntoViewIfNeeded()
  await expect(page.locator('[aria-label^="Loading"]')).toHaveCount(0)

  // A request for data would be a path the build holds no file for, on this address or another
  const origin = new URL(baseURL ?? '').origin
  expect(watched.documents.map((url) => url.origin)).toEqual(watched.documents.map(() => origin))
  expect(watched.requests.filter((url) => url.origin !== origin || !builtFiles.has(url.pathname)).map(String)).toEqual([])
  expect(watched.unrecorded).toEqual([])
  expect(watched.errors).toEqual([])
})

test('refuses a change with the demo explanation', async ({ page }) => {
  await page.goto('/settings')
  const firstName = page.getByLabel('First name')
  await expect(firstName).toHaveValue('Demo')

  await firstName.fill('Visitor')
  await page.getByRole('button', { name: 'Save' }).first().click()

  await expect(page.getByText(SAVE_REFUSAL).first()).toBeVisible()
})

test('opens again on the dashboard when the visitor signs out, without the sign-in page', async ({ page }) => {
  const addresses: string[] = []
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) addresses.push(new URL(frame.url()).pathname)
  })
  await page.goto('/settings')
  await expect(page.getByLabel('First name')).toHaveValue('Demo')

  // At a phone's width the sign-out control sits in the navigation menu
  const menu = page.getByRole('button', { name: /menu/i })
  if (await menu.isVisible()) await menu.click()
  await page.getByRole('button', { name: 'Log out' }).filter({ visible: true }).first().click()

  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByText('Net Worth').first()).toBeVisible()
  expect(addresses).not.toContain('/login')
})
