import { expect, test } from '@playwright/test'

import { createAccount, signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { AT_EVERY_SIZE } from '../support/sizes'
import { API_BASE_URL } from '../support/target'

// The first test runs at every size, since the maintenance screen covers the whole window. The reload
// offer for a server of another version needs a page built with a release number. This suite's dev
// instance builds none and CI builds the page and the server with the same one, so unit tests cover it

const MAINTENANCE_NOTICE = 'Lumina Finance is currently undergoing maintenance. We will be back online very soon.'
const MAINTENANCE_HEADING = "We'll be back soon"

test('covers the app with a maintenance screen, keeps the page under it, and leaves only when the page is refreshed', AT_EVERY_SIZE, async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  await createAccount(request, user, { name: 'Everyday Chequing' })

  // A fake clock lets the test run through minutes of waiting at once, and an eased fade would stop
  // halfway on it, so the test asks for reduced motion and the screen shows at once
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.clock.install()
  let isInMaintenance = false
  await page.route(`${API_BASE_URL}/**`, async (route) => {
    if (!isInMaintenance) {
      await route.continue()
      return
    }
    await route.fulfill({ status: 503, json: { detail: 'Back soon', maintenance: true } })
  })

  await logInViaApi(page, user)
  await openPage(page, '/accounts')
  const search = page.getByPlaceholder('Search accounts...')
  await search.fill('Everyday')

  // Coming back to the window asks the server whether anything changed, and the answer is the maintenance
  isInMaintenance = true
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))

  const screen = page.getByRole('alertdialog', { name: MAINTENANCE_HEADING })
  await expect(screen).toBeVisible()
  await expect(screen.getByText(MAINTENANCE_NOTICE, { exact: true })).toBeVisible()
  await expect(screen.getByRole('button')).toHaveCount(0)
  await expect(page.getByText(/reach the server/)).toHaveCount(0)

  // Nothing of the app under the screen can be reached by the keyboard or a screen reader
  expect(await page.evaluate(() => document.getElementById('root')?.inert)).toBe(true)
  await page.keyboard.press('Tab')
  await expect(screen).toBeFocused()

  // The server answers again from here, and nothing in the app asks it, however long the page waits or
  // however often the window is focused. The screen stays until the person refreshes
  isInMaintenance = false
  const requestsAfterwards: string[] = []
  page.on('request', (sent) => {
    if (sent.url().startsWith(API_BASE_URL)) requestsAfterwards.push(sent.url())
  })
  await page.clock.fastForward(10 * 60_000)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(screen).toBeVisible()
  // A request of the test's own marks the end of the wait, so a request the app sent before it would show
  // in the log ahead of it
  await page.evaluate((url) => fetch(url).catch(() => null), `${API_BASE_URL}/version`)
  expect(requestsAfterwards).toEqual([`${API_BASE_URL}/version`])
  await expect(search).toHaveValue('Everyday')

  await page.reload()

  await expect(screen).toHaveCount(0)
  expect(await page.evaluate(() => document.getElementById('root')?.inert)).toBe(false)
  await expect(page.getByText('Everyday Chequing').first()).toBeVisible()
})

test('keeps the keyboard off an open dialogue under the maintenance screen', async ({ page, request }) => {
  const user = await signUpUser(request)

  await page.emulateMedia({ reducedMotion: 'reduce' })
  let isInMaintenance = false
  await page.route(`${API_BASE_URL}/**`, async (route) => {
    if (isInMaintenance) await route.fulfill({ status: 503, json: { detail: 'Back soon', maintenance: true } })
    else await route.continue()
  })

  await logInViaApi(page, user)
  await openPage(page, '/accounts')
  await page.getByRole('button', { name: 'Add account' }).first().click()
  const dialogue = page.getByRole('dialog', { name: 'Add account' })
  await expect(dialogue).toBeVisible()
  // A shortcut listening on the window from before the maintenance, as a dialogue's save shortcut does
  await page.evaluate(() => {
    const keys: string[] = []
    Object.assign(window, { shortcutKeys: keys })
    window.addEventListener('keydown', (event) => keys.push(event.key), true)
  })

  isInMaintenance = true
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  const screen = page.getByRole('alertdialog', { name: MAINTENANCE_HEADING })
  await expect(screen).toBeVisible()

  // Escape would close the dialogue, and its focus trap would hold Tab, if either reached it
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+Enter')
  await page.keyboard.press('Tab')
  await expect(screen).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(screen).toBeFocused()
  expect(await page.evaluate(() => (window as unknown as { shortcutKeys: string[] }).shortcutKeys)).toEqual([])
  await expect(dialogue).toBeAttached()
})

test('says the server is in maintenance when the app is opened during one', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await page.route(`${API_BASE_URL}/auth/refresh`, async (route) => {
    await route.fulfill({ status: 503, json: { detail: 'Back soon', maintenance: true } })
  })

  await page.goto('/')

  await expect(page.getByRole('heading', { name: MAINTENANCE_HEADING })).toBeVisible()
  await expect(page.getByText(MAINTENANCE_NOTICE, { exact: true })).toBeVisible()
  await expect(page.getByText(/reach the server/)).toHaveCount(0)
  await expect(page.getByRole('button')).toHaveCount(0)
})

test('says the server is in maintenance from the maintenance file when the app is opened and nothing answers', async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  // The whole server is out of reach, since any request it accepted would end the maintenance
  await page.route(`${API_BASE_URL}/**`, async (route) => {
    await route.abort('connectionrefused')
  })
  await page.route('**/maintenance.json', async (route) => {
    await route.fulfill({ status: 200, json: { maintenance: true } })
  })

  await page.goto('/')

  await expect(page.getByText(MAINTENANCE_NOTICE, { exact: true })).toBeVisible()
  await expect(page.getByText(/reach the server/)).toHaveCount(0)
})

test('shows a signed-out visitor the maintenance screen, and gives the sign-in form back on a refresh once the server answers', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  let isDown = true
  await page.route(`${API_BASE_URL}/**`, async (route) => {
    if (isDown) await route.abort('connectionrefused')
    else await route.continue()
  })
  await page.route('**/maintenance.json', async (route) => {
    await route.fulfill({ status: 200, json: { maintenance: isDown } })
  })

  await page.goto('/login')

  await expect(page.getByRole('heading', { name: MAINTENANCE_HEADING })).toBeVisible()
  await expect(page.getByText(MAINTENANCE_NOTICE, { exact: true })).toBeVisible()
  // The sign-in form stays in the page under the screen, so only the screen is counted
  await expect(page.getByRole('alertdialog', { name: MAINTENANCE_HEADING }).getByRole('button')).toHaveCount(0)

  isDown = false
  await page.reload()

  await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: MAINTENANCE_HEADING })).toHaveCount(0)
})

test('shows the screen without asking the server once a browser has refreshed ten times in a minute', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  // The limit counts a minute, so the clock stands still and all eleven loads fall inside one, however
  // slowly the machine loads a page
  await page.clock.setFixedTime(new Date('2026-06-01T12:00:00Z'))
  let serverRequests = 0
  await page.route(`${API_BASE_URL}/**`, async (route) => {
    serverRequests += 1
    await route.abort('connectionrefused')
  })
  await page.route('**/maintenance.json', async (route) => {
    await route.fulfill({ status: 200, json: { maintenance: true } })
  })
  const heading = page.getByRole('heading', { name: MAINTENANCE_HEADING })

  // The load that finds the maintenance is not counted, and each of the ten refreshes after it asks
  await page.goto('/login')
  await expect(heading).toBeVisible()
  for (let refresh = 1; refresh <= 10; refresh += 1) {
    const requestsBefore = serverRequests
    await page.reload()
    await expect(heading).toBeVisible()
    await expect.poll(() => serverRequests).toBeGreaterThan(requestsBefore)
  }
  await page.waitForLoadState('networkidle')
  const requestsOfTenLoads = serverRequests

  await page.reload()

  await expect(heading).toBeVisible()
  // A request of the test's own marks the end of the wait, so a request the held load sent would count
  // ahead of it
  await page.evaluate((url) => fetch(url).catch(() => null), `${API_BASE_URL}/version`)
  expect(serverRequests).toBe(requestsOfTenLoads + 1)
})
