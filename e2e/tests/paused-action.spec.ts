import { expect, test, type Locator, type Page, type Request } from '@playwright/test'

import { createAccount, signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { linkToSampleBankAccount, WORKER_RESULT_TIMEOUT_MS } from '../support/bankSync'
import { NEEDS_BANK_SYNC } from '../support/bankSyncServer'

// Runs on desktop only, and the tap test sets up a touch screen of its own. A control for an action the
// server has paused is greyed with the server's sentence as its tooltip. The backend tests compare that
// sentence with the refusal's, so the page is given the answer here and checked for what it does with it:
// grey the control without taking it out of the keyboard order, show the sentence on hover, keyboard
// focus and tap, and send nothing when it is pressed

const PAUSED_SENTENCE = 'Bank sync is paused for your account'
const TOOLTIP = 'disabled-reason-tooltip'

/** Answers every ask about the action with a closed one, as the server does while a limit holds it */
async function pauseAction(page: Page, action: string) {
  await page.route('**/me/action-status?*', (route) =>
    route.fulfill({ json: { actions: { [action]: { open: false, reason: PAUSED_SENTENCE, reopens_at: null } } } }),
  )
}

/** Expects the tooltip to be faded out, or gone from the page once its fade has ended */
async function expectFadedOut(tooltip: Locator) {
  await expect.poll(() => tooltip.evaluateAll((nodes) => nodes.every((node) => getComputedStyle(node).opacity === '0'))).toBe(true)
}

/** Records every request the page sends to a path, to be read after a request that must have been seen */
function recordRequests(page: Page, method: string, path: RegExp) {
  const sent: Request[] = []
  page.on('request', (request) => {
    if (request.method() === method && path.test(new URL(request.url()).pathname)) sent.push(request)
  })
  return sent
}

/** Links an account to a sample bank account and returns its page's path, with the page signed in */
async function openLinkedAccount(page: Page, request: Parameters<typeof signUpUser>[0]) {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday' })
  await linkToSampleBankAccount(request, user, { accountId: account.id, bankAccountName: 'Everyday Chequing', balances: { balance: '0.00' } })
  await logInViaApi(page, user)
  return `/accounts/${account.id}`
}

test('greys out Sync now with the server sentence, and sends nothing when it is pressed', NEEDS_BANK_SYNC, async ({ page, request }) => {
  const path = await openLinkedAccount(page, request)
  await pauseAction(page, 'sync_now')
  const syncRequests = recordRequests(page, 'POST', /\/bank-link\/sync$/)
  await openPage(page, path)

  const syncNow = page.getByRole('button', { name: 'Sync now', exact: true })
  await expect(syncNow).toHaveAttribute('aria-disabled', 'true', { timeout: WORKER_RESULT_TIMEOUT_MS })
  await expect(syncNow).not.toHaveAttribute('disabled')
  await expect(syncNow).toHaveAccessibleDescription(PAUSED_SENTENCE)

  // Hover shows it
  const tooltip = page.getByTestId(TOOLTIP).filter({ hasText: PAUSED_SENTENCE })
  await syncNow.hover()
  await expect(tooltip).toHaveCSS('opacity', '1')
  await page.mouse.move(0, 0)
  await expectFadedOut(tooltip)

  // Tab reaches it, since it stays in the keyboard order, and focus shows it
  await syncNow.focus()
  await expect(syncNow).toBeFocused()
  await expect(tooltip).toHaveCSS('opacity', '1')

  // Pressing it by click, Enter and Space does nothing
  await syncNow.click({ force: true })
  await page.keyboard.press('Enter')
  await page.keyboard.press('Space')

  // The fence: with the action open again the same press syncs, and only that one request was sent
  await page.unroute('**/me/action-status?*')
  await page.reload()
  const openSyncNow = page.getByRole('button', { name: 'Sync now', exact: true })
  await expect(openSyncNow).not.toHaveAttribute('aria-disabled', 'true', { timeout: WORKER_RESULT_TIMEOUT_MS })
  await openSyncNow.click()
  await expect.poll(() => syncRequests.length).toBe(1)
})

test.describe('on a touch screen', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } })

  test('shows the Sync now sentence on a tap and sends nothing', NEEDS_BANK_SYNC, async ({ page, request }) => {
    const path = await openLinkedAccount(page, request)
    await pauseAction(page, 'sync_now')
    const syncRequests = recordRequests(page, 'POST', /\/bank-link\/sync$/)
    await openPage(page, path)

    const syncNow = page.getByRole('button', { name: 'Sync now', exact: true })
    await expect(syncNow).toHaveAttribute('aria-disabled', 'true', { timeout: WORKER_RESULT_TIMEOUT_MS })
    // Forced, since a control held off with aria-disabled is not enabled to Playwright, though a finger reaches it
    await syncNow.tap({ force: true })
    await expect(page.getByTestId(TOOLTIP).filter({ hasText: PAUSED_SENTENCE })).toHaveCSS('opacity', '1')
    expect(syncRequests).toHaveLength(0)
  })
})
