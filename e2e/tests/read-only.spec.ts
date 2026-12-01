/**
 * Guards a user the server marks read-only: the notice with the server's reason and link shows on
 * every page, Add transaction is held back with its reason and does nothing on a click or Enter, and
 * once the server lifts read only the notice goes and the button works. CI installs no read-only
 * check, so the profile and cache status answers are stubbed, and the server's own refusal is covered
 * by the backend tests
 */
import { expect, test, type Page } from '@playwright/test'

import { createAccount, signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: the notice and the held button behave the same at every size

const REASON = 'Your data stays readable while this is sorted out'
const NOTICE = { reason: REASON, link_label: 'See what to do', link_url: 'https://example.com/help' }

/**
 * Answers the profile and the cache status as the server would for a user it marks read-only, until
 * the returned function lifts it
 */
async function markReadOnly(page: Page): Promise<() => void> {
  let readOnly = true
  await page.route(`${API_BASE_URL}/me`, async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), read_only: readOnly ? NOTICE : null } })
  })
  await page.route(`${API_BASE_URL}/me/cache-status`, async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), read_only_token: readOnly ? 'read-only-1' : null } })
  })
  return () => {
    readOnly = false
  }
}

test('a read-only user sees the reason on every page and cannot add a transaction until it is lifted', async ({ page, request }) => {
  const user = await signUpUser(request)
  // An open account, so Add transaction is held back by read only and not by having nowhere to add to
  await createAccount(request, user, { name: 'Everyday' })
  const lift = await markReadOnly(page)
  await logInViaApi(page, user)

  await test.step('the notice shows the reason and link on the dashboard and the Transactions page', async () => {
    for (const url of ['/dashboard', '/transactions']) {
      await openPage(page, url)
      const notice = page.getByRole('note', { name: 'Your data is read-only' })
      await expect(notice).toContainText(REASON)
      await expect(notice.getByRole('link', { name: 'See what to do' })).toHaveAttribute('href', NOTICE.link_url)
    }
  })

  await test.step('Add transaction is held back with its reason, on a click and on Enter', async () => {
    const add = page.getByRole('button', { name: 'Add transaction' })
    const search = page.getByPlaceholder('Search transactions...')
    await expect(add).toHaveAttribute('aria-disabled', 'true')
    // Forced, since the button says it is unavailable and a plain click would wait for it to be enabled
    await add.click({ force: true })
    // The button's own reason, by what it describes the button as and by the tooltip that shows it, since the notice
    // above carries the same words as its title
    await expect(add).toHaveAccessibleDescription('Your data is read-only')
    // Every held-back control keeps its tooltip on the page at no opacity, so the one shown is the one drawn opaque
    await expect(page.locator('[data-testid="disabled-reason-tooltip"][style*="opacity: 1"]')).toHaveText('Your data is read-only')
    await add.focus()
    await page.keyboard.press('Enter')
    // The search box takes typing only once the click and Enter are handled, so a dialogue they opened would show by then
    await search.fill('fence')
    await expect(search).toHaveValue('fence')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  await test.step('once lifted, the notice goes and Add transaction opens its dialogue', async () => {
    lift()
    await openPage(page, '/transactions')
    await expect(page.getByRole('note', { name: 'Your data is read-only' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Add transaction' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(1)
  })
})
