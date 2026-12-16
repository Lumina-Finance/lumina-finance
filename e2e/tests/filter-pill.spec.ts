import { expect, test, type Locator, type Page } from '@playwright/test'

import { asUser, createAccount, createTransaction, signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { card } from '../support/insights'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: it checks the desktop filter pill, and sets the narrower sizes it checks
// itself

/**
 * Guards the desktop Filters pill on both lists that carry it. Its press animation used to put a
 * second, silent Tab stop on its frame, its closed panel stayed in the Tab order at no height, and
 * opening the page narrower than the desktop toolbar left the pill squashed once the window widened
 */

const LISTS = [
  { name: 'transactions', path: '/transactions', filters: 'Transaction filters', neighbour: 'Import transactions' },
  { name: 'accounts', path: '/accounts', filters: 'Account filters', neighbour: 'Add account' },
] as const

async function openList(page: Page, request: Parameters<typeof signUpUser>[0], path: string) {
  const user = await signUpUser(request)
  await createAccount(request, user, { name: 'Everyday' })
  await logInViaApi(page, user)
  await openPage(page, path)
}

/** Whether focus sits inside the pill's glass, frame and panel included */
function focusIsInside(glass: Locator) {
  return glass.evaluate((node) => node.contains(document.activeElement))
}

for (const list of LISTS) {
  test.describe(`the Filters pill on ${list.name}`, () => {
    // Motion on, since the press animation is what made the frame a stop
    test('is one Tab stop, on its button', async ({ page, request }) => {
      await openList(page, request, list.path)
      const pill = page.getByRole('button', { name: list.filters, exact: true })
      const glass = page.locator('.app-range-glass').filter({ has: pill })

      await pill.focus()
      await page.keyboard.press('Shift+Tab')
      expect(await focusIsInside(glass)).toBe(false)
      await page.keyboard.press('Tab')
      await expect(pill).toBeFocused()
    })

    // Motion on, so focus is handed back while the panel is still closing
    test('keeps its closed panel out of the Tab order', async ({ page, request }) => {
      await openList(page, request, list.path)
      const pill = page.getByRole('button', { name: list.filters, exact: true })
      const glass = page.locator('.app-range-glass').filter({ has: pill })

      await pill.focus()
      await page.keyboard.press('Tab')
      expect(await focusIsInside(glass)).toBe(false)

      await pill.press('Enter')
      await page.keyboard.press('Tab')
      await expect(glass.getByRole('tab').first()).toBeFocused()

      await page.keyboard.press('Escape')
      await expect(pill).toHaveAttribute('aria-expanded', 'false')
      await expect(pill).toBeFocused()
      await page.keyboard.press('Tab')
      expect(await focusIsInside(glass)).toBe(false)
    })

    // The pill is measured while the desktop toolbar is hidden on a narrow page, so it has to measure
    // again once the toolbar shows. It is compared with the same page opened wide
    test('draws at its full size after the window widens from a narrow load', async ({ page, request }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.setViewportSize({ width: 768, height: 900 })
      await openList(page, request, list.path)
      const pill = page.getByRole('button', { name: list.filters, exact: true })
      const glass = page.locator('.app-range-glass').filter({ has: pill })
      const neighbour = page.getByRole('button', { name: list.neighbour, exact: true })
      const measure = async () => {
        const box = (await glass.boundingBox())!
        const beside = (await neighbour.boundingBox())!
        return { width: Math.round(box.width), height: Math.round(box.height), top: Math.round(box.y - beside.y) }
      }
      const wide = await measure()

      await page.setViewportSize({ width: 390, height: 900 })
      await openPage(page, list.path)
      await expect(pill).toBeHidden()
      await page.setViewportSize({ width: 768, height: 900 })
      await expect(pill).toBeVisible()
      await expect.poll(measure).toEqual(wide)
    })
  })
}

// The panel under the Accounts and Transactions pills opens fully when the pill is pressed and is gone again
// when it is pressed once more
for (const list of LISTS) {
  test(`the panel under the ${list.name} pill opens and closes`, async ({ page, request }) => {
    await openList(page, request, list.path)
    const pill = page.getByRole('button', { name: list.filters, exact: true })
    const glass = page.locator('.app-range-glass').filter({ has: pill })
    await expect(pill).toHaveAttribute('aria-expanded', 'false')
    const height = () => glass.evaluate((node) => (node.lastElementChild as HTMLElement).getBoundingClientRect().height)

    expect(await height()).toBe(0)
    await pill.click()
    await expect(pill).toHaveAttribute('aria-expanded', 'true')
    await expect.poll(height, 'the panel opens').toBeGreaterThan(50)

    await pill.click()
    await expect(pill).toHaveAttribute('aria-expanded', 'false')
    await expect.poll(height, 'the panel closes').toBe(0)
  })
}

// No control on the six pages of the sidebar reads a 0.4s transition, and every pill reads the shared durations. The pills used to read 0.4s. The pages are
// sampled as they open for a user with one account, so controls that only data brings in are not in it
const SIX_PAGES = ['/', '/accounts', '/transactions', '/budgets', '/insights', '/settings']
// Settings shows one group of its sections at a time, so its other groups are opened too
const OTHER_SETTINGS_GROUPS = ['/settings#runway', '/settings#categories', '/settings#import-rules']

test('no control on the six pages has a transition of 0.4s and every pill reads the shared durations', async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const user = await signUpUser(request)
  await createAccount(request, user, { name: 'Everyday' })
  await logInViaApi(page, user)

  for (const path of [...SIX_PAGES, ...OTHER_SETTINGS_GROUPS]) {
    await openPage(page, path)
    const slow = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('*')]
      .filter((node) => getComputedStyle(node).transitionDuration.split(', ').includes('0.4s'))
      .map((node) => `${node.tagName.toLowerCase()}.${node.className.toString().split(' ').slice(0, 3).join('.')}`))
    expect(slow, `${path} has a 0.4s transition`).toEqual([])

    // Every pill on the page also reads the acceptance durations: the look eases over 0.3s, the focus ring
    // fades over 0.15s and the head eases its padding over 0.3s. Accounts, Transactions and Insights have pills
    const pills = await page.evaluate(() => {
      const read = (element: Element, property: string) => {
        const style = getComputedStyle(element)
        return style.transitionDuration.split(', ')[style.transitionProperty.split(', ').indexOf(property)]
      }
      return [...document.querySelectorAll('.app-range-glass')].map((glass) => ({
        focus: read(glass, 'outline-color'),
        look: read(glass, 'background-color'),
        padding: read(glass.querySelector('.app-range-glass-head')!, 'padding-top'),
      }))
    })
    if (['/accounts', '/transactions', '/insights'].includes(path)) expect(pills.length, `${path} shows no pill`).toBeGreaterThan(0)
    for (const pill of pills) expect(pill, `${path} pill durations`).toEqual({ focus: '0.15s', look: '0.3s', padding: '0.3s' })
  }
})

// The merchant category filter pill on Insights, reached by keyboard. With reduced motion its look and its
// padding have no easing and its focus ring no transition at all
test('the merchant category filter pill has no transition with reduced motion', async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday' })
  const merchant = await request.post(`${API_BASE_URL}/merchants`, { headers: asUser(user), data: { name: 'Pill Grocer' } })
  expect(merchant.status()).toBe(201)
  await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', merchantName: 'Pill Grocer', amount: -30000 })
  await logInViaApi(page, user)
  await openPage(page, '/insights')

  const distribution = card(page, 3)
  const pill = distribution.getByRole('button', { name: 'Merchant category filter' }).filter({ visible: true }).first()
  await pill.scrollIntoViewIfNeeded()
  // The card loads once it is scrolled into view, and its FX status icon comes in before the pill in the Tab
  // order when it has loaded. Pressing Tab before then lands on that icon instead of the pill
  await expect(distribution.getByRole('button', { name: 'Merchant distribution FX status' })).toBeVisible()
  await pill.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(pill).toBeFocused()

  const durations = await pill.evaluate((node) => {
    const read = (element: Element, property: string) => {
      const style = getComputedStyle(element)
      return style.transitionDuration.split(', ')[style.transitionProperty.split(', ').indexOf(property)]
    }
    // The glass around the pill draws its look and its focus ring, and the pill's own head eases its padding
    const glass = node.closest('.app-range-glass')!
    return { focus: read(glass, 'outline-color'), look: read(glass, 'background-color'), padding: read(node, 'padding-top') }
  })
  // With reduced motion the focus ring has no transition at all, so it reads no duration
  expect(durations).toEqual({ focus: undefined, look: '0s', padding: '0s' })
})
