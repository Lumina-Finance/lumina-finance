import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'

// Runs on the desktop project only: it sets the four widths it checks itself, the sidebar at 1920px and 1280px and
// the compact menu at 768px and 390px

// A new account's last sections are short, so the page cannot scroll Tax-advantaged categories up to the line
// where the navigation counts a section as reached. Choosing that section scrolls the page as far as the page
// goes and, a moment later, the navigation used to fall back to Import rules, the section before it

const LAST = 'Tax-advantaged categories'
const BEFORE_LAST = 'Import rules'

// The navigation ignores the page's scrolling for this long after a choice. Its answer to the scroll the
// choice causes comes once the pause is over, so the test runs the page's clock past the pause instead of waiting
const SCROLL_SPY_PAUSE_MS = 700

async function isScrolledToEnd(page: Page) {
  return page.evaluate(() => {
    const root = document.documentElement
    return window.scrollY + root.clientHeight >= root.scrollHeight - 1
  })
}

async function describeScroll(page: Page) {
  return page.evaluate(() => {
    const root = document.documentElement
    return `scrolled ${window.scrollY}px of ${root.scrollHeight - root.clientHeight}px`
  })
}

/**
 * Opens Settings at a window size, on a page clock and with reduced motion. The clock lets the test end the
 * navigation's pause on demand, and reduced motion keeps a list that has just arrived from easing its height
 * open. An ease still running after a choice would move the sections once the page had been sent to the end
 */
async function openSettings(page: Page, request: APIRequestContext, size: { width: number; height: number }) {
  await page.setViewportSize(size)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.clock.install()
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  // The page sets its scroll from where the sections stand when one is chosen, so a list that arrives after
  // the choice would move every section below it and leave the page short of where it was sent
  await expect(page.getByText('No import rules yet.', { exact: false })).toBeVisible()
  await expect(page.getByText('No tax-advantaged categories yet.', { exact: true })).toBeVisible()
  await page.waitForLoadState('networkidle')
}

/**
 * Ends the navigation's pause right after a choice, while the page is still scrolling to the section, so the
 * scroll events that follow reach the navigation as they would a moment later. Then waits until the page has
 * stopped scrolling
 */
async function waitForScrollToSettle(page: Page) {
  await page.clock.runFor(SCROLL_SPY_PAUSE_MS)
  let last = -1
  await expect
    .poll(
      async () => {
        const now = await page.evaluate(() => window.scrollY)
        const still = now === last
        last = now
        return still
      },
      { intervals: [400] },
    )
    .toBe(true)
}

for (const size of [
  { width: 1920, height: 1080 },
  { width: 1280, height: 800 },
]) {
  test(`keeps the last section current in the sidebar at ${size.width}px once the page settles`, async ({
    page,
    request,
  }) => {
    await openSettings(page, request, size)
    const sections = page.getByRole('navigation', { name: 'Settings sections' })
    const last = sections.getByRole('button', { name: LAST, exact: true })
    const beforeLast = sections.getByRole('button', { name: BEFORE_LAST, exact: true })

    await last.click()
    await waitForScrollToSettle(page)

    expect(await isScrolledToEnd(page), `the page ends at the last section's choice, ${await describeScroll(page)}`).toBe(true)
    await expect(last).toHaveAttribute('aria-current', 'true')
    await expect(beforeLast).not.toHaveAttribute('aria-current')
  })

  test(`makes the section before the last current in the sidebar at ${size.width}px, wherever the page ends`, async ({
    page,
    request,
  }) => {
    await openSettings(page, request, size)
    const sections = page.getByRole('navigation', { name: 'Settings sections' })

    await sections.getByRole('button', { name: BEFORE_LAST, exact: true }).click()
    await waitForScrollToSettle(page)

    await expect(sections.getByRole('button', { name: BEFORE_LAST, exact: true })).toHaveAttribute('aria-current', 'true')
    await expect(sections.getByRole('button', { name: LAST, exact: true })).not.toHaveAttribute('aria-current')
  })

  test(`shows the last section after a wheel scroll to the end, and an earlier one after scrolling back, at ${size.width}px`, async ({
    page,
    request,
  }) => {
    await openSettings(page, request, size)
    const sections = page.getByRole('navigation', { name: 'Settings sections' })
    const last = sections.getByRole('button', { name: LAST, exact: true })

    await page.mouse.move(size.width / 2, size.height / 2)
    await page.mouse.wheel(0, 100_000)
    await expect.poll(() => isScrolledToEnd(page)).toBe(true)
    await expect(last).toHaveAttribute('aria-current', 'true')

    await page.mouse.wheel(0, -400)
    await expect(last).not.toHaveAttribute('aria-current')
  })
}

for (const size of [
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
]) {
  test(`names the chosen last section on the compact menu's button at ${size.width}px`, async ({ page, request }) => {
    await openSettings(page, request, size)

    await page.getByRole('button', { name: 'Profile', exact: true }).click()
    await page
      .getByRole('navigation', { name: 'Settings sections' })
      .getByRole('button', { name: LAST, exact: true })
      .click()
    await waitForScrollToSettle(page)

    expect(await isScrolledToEnd(page), `the page ends at the last section's choice, ${await describeScroll(page)}`).toBe(true)
    await expect(page.getByRole('button', { name: LAST, exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: BEFORE_LAST, exact: true })).toHaveCount(0)
  })
}
