/**
 * Guards the providers an account with no password may re-confirm with in Security settings: a linked
 * provider the server no longer offers stays listed and marked, and is never offered as a way to confirm,
 * since it can't sign anyone in
 */
import { expect, test, type Route } from '@playwright/test'

import { signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { stubLinkedProviders } from '../support/linkedProviders'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: the list and the chooser offer the same providers at every size

test('offers only the linked providers the server still offers when an account with no password confirms', async ({ page, request }) => {
  const user = await signUpUser(request)
  await stubLinkedProviders(page, ['work-idp', 'home-idp', 'retired-idp'], ['retired-idp'])
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')

  const rows = page.locator('#security').getByRole('listitem')
  await expect(rows.filter({ hasText: 'retired-idp' })).toContainText('no longer offered by this server')
  await rows.filter({ hasText: 'work-idp' }).getByRole('button', { name: 'Unlink' }).click()

  const chooser = page.getByRole('dialog', { name: "Confirm it's you" })
  await expect(chooser.getByRole('button', { name: /idp/ })).toHaveText(['work-idp', 'home-idp'])
})

test('closes the chooser with Cancel and leaves the provider linked', async ({ page, request }) => {
  const user = await signUpUser(request)
  await stubLinkedProviders(page, ['work-idp', 'home-idp'])
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')

  const unlink = page.locator('#security').getByRole('listitem').filter({ hasText: 'work-idp' }).getByRole('button', { name: 'Unlink' })
  await unlink.click()
  const chooser = page.getByRole('dialog', { name: "Confirm it's you" })
  await chooser.getByRole('button', { name: 'Cancel' }).click()

  await expect(chooser).toBeHidden()
  await expect(unlink).toBeVisible()
})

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

    for (const name of ['Set up a password', 'Sign out of all other devices', 'Delete profile']) {
      const button = page.getByRole('button', { name, exact: true })
      await expect(button).toBeDisabled()
      // A held-off control with a reason is marked aria-disabled and stays hoverable, so this one has none
      await expect(button).not.toHaveAttribute('aria-disabled', 'true')
      await button.hover({ force: true })
      await expect(page.getByRole('tooltip')).toHaveCount(0)
    }
    await expect(page.getByText('No sign-in provider this server offers is linked to this account')).toHaveCount(0)
  })
}
