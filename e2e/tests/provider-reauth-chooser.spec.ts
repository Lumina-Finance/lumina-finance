/**
 * Guards the providers an account with no password may re-confirm with in Security settings: a linked
 * provider the server no longer offers stays listed and marked, and is never offered as a way to confirm,
 * since it can't sign anyone in. From 1050px wide the chooser once had no close button
 */
import { expect, test, type Locator, type Page, type Route } from '@playwright/test'

import { signUpUser } from '../support/api'
import { logInViaApi, openPage, waitForScrollToRest } from '../support/app'
import { stubLinkedProviders } from '../support/linkedProviders'
import { API_BASE_URL } from '../support/target'

// Runs on desktop, since the list and the chooser offer the same providers at every size, except where a
// phone lays the chooser out differently

test('offers only the linked providers the server still offers when an account with no password confirms', async ({ page, request }) => {
  const user = await signUpUser(request)
  await stubLinkedProviders(page, ['work-idp', 'home-idp', 'retired-idp'], ['retired-idp'])
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')

  const rows = page.locator('#security').getByRole('listitem')
  const retired = rows.filter({ hasText: 'retired-idp' })
  await expect(retired.getByText('Linked', { exact: true })).toHaveCount(0)
  await retired.getByText('Deprecated').hover()
  const reason = page.getByTestId('disabled-reason-tooltip').filter({ hasText: 'This server no longer offers retired-idp' })
  await expect(reason).toBeVisible()
  await rows.filter({ hasText: 'work-idp' }).getByRole('button', { name: 'Unlink' }).click()

  const chooser = page.getByRole('dialog', { name: "Confirm it's you" })
  await expect(chooser.getByRole('button', { name: /idp/ })).toHaveText(['work-idp', 'home-idp'])

  await test.step('Cancel closes the chooser without confirming or unlinking', async () => {
    const authRequests: string[] = []
    page.on('request', (sent) => {
      if (sent.url().includes('/auth/oidc/') && sent.method() !== 'GET') authRequests.push(`${sent.method()} ${sent.url()}`)
    })
    await chooser.getByRole('button', { name: 'Cancel' }).click()

    await expect(chooser).toBeHidden()
    expect(authRequests).toEqual([])
  })

  await test.step('Close beside the title closes the chooser on a computer too', async () => {
    await rows.filter({ hasText: 'work-idp' }).getByRole('button', { name: 'Unlink' }).click()
    await chooser.getByRole('button', { name: 'Close' }).click()
    await expect(chooser).toBeHidden()
  })
})

test.describe('390x844', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  // The chooser has little in it, and a phone draws it over the whole screen, so its footer must not sit
  // under the provider buttons with the rest of the screen empty below
  test('keeps the chooser\'s Cancel footer at the bottom of a phone screen', async ({ page, request }) => {
    const user = await signUpUser(request)
    await stubLinkedProviders(page, ['work-idp', 'home-idp'])
    await logInViaApi(page, user)
    await openPage(page, '/settings#security')
    await page.locator('#security').getByRole('listitem').filter({ hasText: 'work-idp' }).getByRole('button', { name: 'Unlink' }).click()

    const chooser = page.getByRole('dialog', { name: "Confirm it's you" })
    const cancel = chooser.getByRole('button', { name: 'Cancel' })
    await expect(cancel).toBeVisible()
    await expect.poll(() => footerGapToPanelBottom(cancel)).toBeCloseTo(0, 0)
  })

  // Set a password, opened once the provider confirms, holds its footer inside a form
  test('keeps Set a password\'s footer at the bottom of a phone screen', async ({ page, request }) => {
    const user = await signUpUser(request)
    await stubLinkedProviders(page, ['work-idp'])
    await logInViaApi(page, user)
    await openPage(page, '/budgets')

    const dialogue = await openSetPassword(page)
    const submit = dialogue.getByRole('button', { name: 'Set password' })
    await expect(submit).toBeVisible()
    await expect.poll(() => footerGapToPanelBottom(submit)).toBeCloseTo(0, 0)

    await test.step('Cancel and Set password share the footer in halves, and Cancel closes it without setting one', async () => {
      const passwordPosts: string[] = []
      page.on('request', (sent) => {
        if (sent.method() === 'POST' && sent.url().includes('/auth/password/set')) passwordPosts.push(sent.url())
      })
      const cancel = dialogue.getByRole('button', { name: 'Cancel' })
      const [cancelBox, submitBox] = await Promise.all([cancel.boundingBox(), submit.boundingBox()])
      expect(cancelBox!.width).toBeCloseTo(submitBox!.width, 0)
      expect(cancelBox!.x).toBeLessThan(submitBox!.x)
      await cancel.click()
      await expect(dialogue).toBeHidden()
      expect(passwordPosts).toEqual([])
    })
  })
})

/** Opens Set a password as the provider confirmation's return does */
async function openSetPassword(page: Page) {
  await page.evaluate(() => {
    window.history.pushState({ usr: { setPassword: true }, key: `set-password-${Date.now()}`, idx: 1 }, '', '/settings#security')
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
  })
  const dialogue = page.getByRole('dialog', { name: 'Set a password' })
  await expect(dialogue).toBeVisible()
  return dialogue
}

test('shows a failed Set a password beside its buttons and gives focus back', async ({ page, request }) => {
  const user = await signUpUser(request)
  await stubLinkedProviders(page, ['work-idp'])
  await page.route(`${API_BASE_URL}/auth/password/set`, (route) =>
    route.fulfill({ status: 500, json: { detail: 'Could not set the password.' } }))
  await logInViaApi(page, user)
  await openPage(page, '/budgets')
  const dialogue = await openSetPassword(page)

  const password = 'a-Long-enough-passw0rd!'
  await dialogue.getByLabel('New password', { exact: true }).fill(password)
  await dialogue.getByLabel('Confirm password', { exact: true }).fill(password)
  const submit = dialogue.getByRole('button', { name: 'Set password' })
  await submit.click()

  await test.step('the failure shows just above the buttons, and focus returns to Set password', async () => {
    const alert = dialogue.getByRole('alert').filter({ hasText: /Could not set/ })
    await expect(alert).toBeVisible()
    const [alertBox, submitBox] = await Promise.all([alert.boundingBox(), submit.boundingBox()])
    expect(alertBox!.y + alertBox!.height).toBeLessThanOrEqual(submitBox!.y)
    expect(submitBox!.y - (alertBox!.y + alertBox!.height)).toBeLessThan(48)
    await expect(submit).toBeFocused()
  })
})

/**
 * Measured to the inside of the dialogue's own bottom border, since the footer can't cover that border.
 * Polled, since the dialogue slides in as it opens
 */
async function footerGapToPanelBottom(inFooter: Locator): Promise<number> {
  return inFooter.evaluate((element) => {
    const footer = element.closest('.app-modal-footer')
    const panel = element.closest('[role="dialog"]')
    if (!footer || !panel) return Number.NaN
    const inside = panel.getBoundingClientRect().bottom - parseFloat(getComputedStyle(panel).borderBottomWidth)
    return inside - footer.getBoundingClientRect().bottom
  })
}

test('holds off setting a password, saying why, when no linked provider is offered by the server any more', async ({ page, request }) => {
  const user = await signUpUser(request)
  await stubLinkedProviders(page, ['retired-idp'], ['retired-idp'])
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')

  const button = page.locator('#security').getByRole('button', { name: 'Set up a password' })
  await expect(button).toHaveAttribute('aria-disabled', 'true')
  await button.hover()

  // The reason is also kept in a hidden description for screen readers, so only the shown copy is checked
  await expect(page.getByText('No sign-in provider this server offers is linked to this account').and(page.locator('[aria-hidden="true"]'))).toBeVisible()

  // Neither a click nor Enter starts a re-confirm: no provider request, no chooser, no navigation
  const providerPosts: string[] = []
  page.on('request', (sent) => {
    if (sent.method() === 'POST' && sent.url().includes('/auth/oidc/')) providerPosts.push(sent.url())
  })
  const settingsUrl = page.url()
  // Forced, since Playwright waits for an aria-disabled button to become enabled before it clicks
  await button.click({ force: true })
  await button.focus()
  await page.keyboard.press('Enter')

  await expect(page.getByRole('dialog', { name: "Confirm it's you" })).toHaveCount(0)
  expect(page.url()).toBe(settingsUrl)
  expect(providerPosts).toEqual([])
})

// A providers list that failed or is still loading says nothing about the account, so the controls wait
// without claiming that no provider is linked
for (const [state, answer] of [
  ['failed to load', (route: Route) => route.fulfill({ status: 500, json: { detail: 'Server error' } })],
  ['still loading', () => new Promise<void>(() => {})],
] as const) {
  test(`holds the re-confirm controls off, with no reason, while the offered providers ${state}`, async ({ page, request }) => {
    const user = await signUpUser(request)
    await stubLinkedProviders(page, ['work-idp'])
    // The later route answers first, so the providers list takes this answer
    await page.route(`${API_BASE_URL}/auth/oidc/providers`, answer)
    await logInViaApi(page, user)
    await openPage(page, '/settings#security')
    // The link to Security scrolls there smoothly, and on a loaded host that can land after a hover below
    // scrolled to another control, carrying it out of view
    await expect(page.locator('#security')).toBeInViewport()
    await waitForScrollToRest(page)

    for (const name of ['Set up a password', 'Sign out of all other devices', 'Delete profile']) {
      const button = page.getByRole('button', { name, exact: true })
      await expect(button).toBeDisabled()
      // A held-off control with a reason is marked aria-disabled and stays hoverable, so this one has none
      await expect(button).not.toHaveAttribute('aria-disabled', 'true')
      // The page scrolls smoothly, so the button is brought into view and the scroll left to finish first,
      // as a hover's own scroll can still be moving when it checks the button is in view
      await button.scrollIntoViewIfNeeded()
      await waitForScrollToRest(page)
      await button.hover({ force: true })
      await expect(page.getByRole('tooltip')).toHaveCount(0)
    }
    await expect(page.getByText('No sign-in provider this server offers is linked to this account')).toHaveCount(0)
  })
}
