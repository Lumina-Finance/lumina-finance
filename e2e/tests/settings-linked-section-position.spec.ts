/**
 * Guards a link to a Settings section against landing short: the sections above it fill with their
 * data after the page opens and grow. That used to push the linked section down from where the one
 * scroll to it had aimed. Also guards the correction against fighting a reader who scrolls meanwhile
 */
import { expect, test, type Page } from '@playwright/test'

import { asUser, createAccount, createCategory, createTaxAdvantagedCategory, signUpUser, type TestUser } from '../support/api'
import { logInViaApi, openPage, SAVED_QUERY_CACHE_KEY } from '../support/app'
import { expectSectionAtTop } from '../support/settings'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: only a window from 1200px wide shows other sections above a linked one

const WIDE = { width: 1280, height: 800 }
const SHORT = { width: 1280, height: 400 }

// The reads the page makes as it opens to fill the sections above and below the links
const HELD_READS = new Set([
  '/accounts',
  '/categories',
  '/merchants',
  '/tags',
  '/tax-advantaged-categories',
  '/auth/oidc/identities',
])

async function seedSections(request: Parameters<typeof signUpUser>[0], user: TestUser): Promise<void> {
  for (let index = 1; index <= 12; index += 1) {
    await createCategory(request, user, { name: `Category ${index}` })
    const merchant = await request.post(`${API_BASE_URL}/merchants`, { headers: asUser(user), data: { name: `Merchant ${index}` } })
    expect(merchant.status()).toBe(201)
    const tag = await request.post(`${API_BASE_URL}/tags`, { headers: asUser(user), data: { name: `Tag ${index}` } })
    expect(tag.status()).toBe(201)
  }
  for (const name of ['Everyday', 'Savings', 'Travel']) await createAccount(request, user, { name })
  for (const name of ['Retirement', 'Education', 'Home']) await createTaxAdvantagedCategory(request, user, name)
}

/**
 * Holds back the reads that fill the sections, so the page opens before they land, and drops the
 * cache the browser saved so the page cannot draw them from it
 *
 * @returns A function that lets the held reads through
 */
async function holdSectionReads(page: Page): Promise<() => void> {
  await page.addInitScript((key) => localStorage.removeItem(key), SAVED_QUERY_CACHE_KEY)
  let letThrough!: () => void
  const letThroughAfter = new Promise<void>((resolve) => {
    letThrough = resolve
  })
  // An API at the root of its own address has no prefix, and the bare slash is part of the path
  const apiPrefix = new URL(API_BASE_URL).pathname.replace(/\/$/, '')
  await page.route(
    (url) => url.href.startsWith(API_BASE_URL) && HELD_READS.has(url.pathname.slice(apiPrefix.length)),
    async (route) => {
      if (route.request().method() === 'GET') await letThroughAfter
      return route.continue()
    },
  )
  return letThrough
}

/** Resolves once the page has stopped scrolling, since a link's smooth scroll takes a moment to end */
async function waitForScrollToEnd(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => {
    let last = window.scrollY
    let steadyFrames = 0
    const check = () => {
      steadyFrames = window.scrollY === last ? steadyFrames + 1 : 0
      last = window.scrollY
      if (steadyFrames >= 10) resolve()
      else requestAnimationFrame(check)
    }
    requestAnimationFrame(check)
  }))
}

const LINKS = [
  { name: 'tags', id: 'tags', above: 'merchants', loadedText: 'Merchant 12' },
  { name: 'tax-advantaged categories', id: 'tax-advantaged-categories', above: 'runway', loadedText: '0 of 3 selected' },
]

/** How far down the page a section starts, so a section pushed down by growth above it reads larger */
const depthInPage = (page: Page, id: string) =>
  page.evaluate((sectionId) => {
    const section = document.getElementById(sectionId)
    if (!section) throw new Error(`no section ${sectionId}`)
    return section.getBoundingClientRect().top + window.scrollY
  }, id)

for (const { name, id, above, loadedText } of LINKS) {
  test(`leaves a link to ${name} at the top once the sections above it have loaded`, async ({ page, request }) => {
    const user = await signUpUser(request)
    await seedSections(request, user)
    await page.setViewportSize(WIDE)
    await logInViaApi(page, user)
    const letReadsThrough = await holdSectionReads(page)

    await openPage(page, `/settings#${id}`)
    // The reads are held back, so the section above has yet to grow
    await expect(page.locator(`#${above}`)).not.toContainText(loadedText)
    const depthBeforeLoading = await depthInPage(page, id)

    letReadsThrough()
    await expect(page.locator(`#${above}`)).toContainText(loadedText)
    await expect.poll(() => depthInPage(page, id), { message: 'the sections above pushed it down' })
      .toBeGreaterThan(depthBeforeLoading)
    await expectSectionAtTop(page, page.locator(`#${id}`))
  })
}

test('lets a reader who scrolls while the page loads stay where they scrolled to', async ({ page, request }) => {
  const user = await signUpUser(request)
  await seedSections(request, user)
  // Short enough that the page scrolls before its lists have loaded
  await page.setViewportSize(SHORT)
  await logInViaApi(page, user)
  const letReadsThrough = await holdSectionReads(page)

  await openPage(page, '/settings#tags')
  await expect(page.locator('#tags')).not.toContainText('Tag 12')
  await expect.poll(() => page.evaluate(() => window.scrollY), { message: 'the link scrolled the page' }).toBeGreaterThan(0)
  await waitForScrollToEnd(page)

  await page.mouse.move(SHORT.width / 2, SHORT.height / 2)
  await page.mouse.wheel(0, -10_000)
  await expect.poll(() => page.evaluate(() => window.scrollY), { message: 'the reader scrolled back to the top' }).toBe(0)

  letReadsThrough()
  await expect(page.locator('#merchants')).toContainText('Merchant 12')
  await expect(page.locator('#tags')).toContainText('Tag 12')
  // Two frames, since a correction would run the frame after the page grew
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
})
