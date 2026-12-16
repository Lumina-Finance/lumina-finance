/**
 * Guards Delete profile at the bottom of Settings: the dialogue holds off until the user types delete,
 * the password confirms it, the app lands on the sign-in screen saying the profile is gone, and the
 * password no longer signs in. Where a waiting period applies, the dialogue and the sign-in screen name
 * the date, and the profile is held to a screen that cancels the deletion or signs out
 */
import { expect, test, type Page, type Route } from '@playwright/test'

import { daysFromTodayInTestTimezone, formatDateLabel, signUpUser, todayInTestTimezone } from '../support/api'
import { logInViaApi, openPage, pinToday, waitForPageReady } from '../support/app'
import { checkSubmitTransition } from '../support/buttonPending'
import { stubLinkedProviders } from '../support/linkedProviders'
import { API_BASE_URL, BASE_URL } from '../support/target'

// Runs on desktop only: the section and its dialogue behave the same at every size

const DELETE_URL = `${API_BASE_URL}/auth/profile/delete`

test('deletes the profile once the user types delete and confirms with the password', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')

  await page.locator('#delete-profile').getByRole('button', { name: 'Delete profile', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete your profile and all your data?' })

  // Pressing Delete profile before typing the word only says what is missing
  await dialog.getByRole('button', { name: 'Delete profile', exact: true }).click()
  await expect(dialog.getByRole('alert')).toHaveText('Please type delete to confirm')
  // With no waiting period the warning stays as it was
  await expect(dialog.getByText('This will permanently delete all your data and is irrevocable.')).toBeVisible()

  await dialog.getByRole('textbox').fill('delete')
  await dialog.getByRole('button', { name: 'Delete profile', exact: true }).click()

  const stepUp = page.getByRole('dialog', { name: 'Delete profile' })
  await stepUp.getByLabel('Current password').fill(user.password)
  const deleted = page.waitForResponse((response) => response.url() === DELETE_URL && response.request().method() === 'POST')
  await stepUp.getByRole('button', { name: 'Delete profile', exact: true }).click()
  const answer = await deleted
  expect(answer.status()).toBe(200)
  expect(await answer.json()).toEqual({ deletion_due_at: null })

  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('status').filter({ hasText: 'Your profile and data were deleted.' })).toBeVisible()

  // The message shows once, so reloading the sign-in screen drops it
  await page.reload()
  await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible()
  await expect(page.getByText('Your profile and data were deleted.')).toHaveCount(0)

  const signIn = await request.post(`${API_BASE_URL}/auth/login`, { data: { email: user.email, password: user.password } })
  expect(signIn.status()).toBe(401)
})

test('asks for the word again after the password step is closed', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const open = page.locator('#delete-profile').getByRole('button', { name: 'Delete profile', exact: true })
  const dialog = page.getByRole('dialog', { name: 'Delete your profile and all your data?' })

  await open.click()
  await dialog.getByRole('textbox').fill('delete')
  await dialog.getByRole('button', { name: 'Delete profile', exact: true }).click()
  const stepUp = page.getByRole('dialog', { name: 'Delete profile' })
  await expect(stepUp).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(stepUp).toBeHidden()

  await open.click()
  await expect(dialog.getByRole('textbox')).toHaveValue('')
})

test('keeps the export dialogue over the deletion until the export has finished', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/auth/profile/export', async (route) => {
    await held
    await route.continue()
  })

  await page.locator('#delete-profile').getByRole('button', { name: 'Delete profile', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete your profile and all your data?' })
  await dialog.getByRole('textbox').fill('delete')
  await dialog.getByRole('button', { name: 'Export all data' }).click()
  // The export asks for its range in a dialogue over this one, and all time is already chosen
  const rangeDialog = page.getByRole('dialog', { name: 'Export all data', exact: true })
  await rangeDialog.getByRole('button', { name: 'Export', exact: true }).click()
  // The identity check of the export takes the range dialogue's place over the deletion's. Both carry the same
  // name, and the range dialogue stays in the page while it fades, so the check is the one asking for the password
  const exportCheck = page
    .getByRole('dialog', { name: 'Export all data', exact: true })
    .filter({ has: page.getByLabel('Current password') })
  await exportCheck.getByLabel('Current password').fill(user.password)
  await exportCheck.getByRole('button', { name: 'Export', exact: true }).click()
  // The check turns into the export's progress at once, preparing the export while the first part is on its way,
  // and covers the deletion's dialogue until the file is made
  const exporting = page.getByRole('dialog', { name: 'Exporting your data' })
  await expect(exporting.getByText('Preparing your export', { exact: true })).toBeVisible()
  await expect(exporting.getByText('Working out the time left', { exact: true })).toBeVisible()
  await expect(exporting.getByText('Please keep this page open until the file saves.')).toBeVisible()
  const stepUp = page.getByRole('dialog', { name: 'Delete profile' })
  await expect(stepUp).toBeHidden()

  const downloaded = page.waitForEvent('download')
  release()
  await downloaded
  await expect(exporting).toBeHidden()
  await dialog.getByRole('button', { name: 'Delete profile', exact: true }).click()
  await expect(stepUp).toBeVisible()
})

test('exports the data from the delete dialogue only after the password is confirmed', async ({ page, request }) => {
  const today = await pinToday(page)
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')

  await page.locator('#delete-profile').getByRole('button', { name: 'Delete profile', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete your profile and all your data?' })
  await dialog.getByRole('button', { name: 'Export all data' }).click()
  // The range dialogue comes first, with all time chosen, and the identity check takes its place
  await page.getByRole('dialog', { name: 'Export all data', exact: true }).getByRole('button', { name: 'Export', exact: true }).click()
  const exportCheck = page.getByRole('dialog', { name: 'Export all data' }).filter({ has: page.getByLabel('Current password') })
  await expect(exportCheck.getByText("Please confirm it's you to export your data.")).toBeVisible()

  // A wrong password stays in the check, and no file is made
  await exportCheck.getByLabel('Current password').fill('not the password')
  await exportCheck.getByRole('button', { name: 'Export', exact: true }).click()
  await expect(exportCheck.getByRole('alert')).toContainText('Your password was incorrect.')
  await expect(exportCheck).toBeVisible()

  await exportCheck.getByLabel('Current password').fill(user.password)
  const downloaded = page.waitForEvent('download')
  await exportCheck.getByRole('button', { name: 'Export', exact: true }).click()
  const file = await downloaded
  expect(file.suggestedFilename()).toBe(`lumina-finance-export-${today}.zip`)
  await expect(exportCheck).toBeHidden()

  // The deletion is offered again once the copy is saved
  await dialog.getByRole('textbox').fill('delete')
  await dialog.getByRole('button', { name: 'Delete profile', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Delete profile' })).toBeVisible()
})

// A range too large to serve sends the copy back to its dates, as the export from Settings does, rather than to a message
test('brings back the export dialogue with the reason when the copy taken before deleting is too large', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await page.route(`${API_BASE_URL}/auth/profile/export**`, (route) =>
    route.fulfill({
      status: 422,
      contentType: 'application/json',
      body: JSON.stringify({ detail: 'This export is too large, so please choose a shorter range', export_too_large: { latest_end: null } }),
    }),
  )
  await openPage(page, '/settings')

  await page.locator('#delete-profile').getByRole('button', { name: 'Delete profile', exact: true }).click()
  await page.getByRole('dialog', { name: 'Delete your profile and all your data?' }).getByRole('button', { name: 'Export all data' }).click()
  const range = page.getByRole('dialog', { name: 'Export all data', exact: true }).filter({ has: page.getByRole('checkbox', { name: 'Export all' }) })
  await range.getByRole('checkbox', { name: 'Export all' }).click()
  await range.getByRole('button', { name: 'Export', exact: true }).click()
  const exportCheck = page.getByRole('dialog', { name: 'Export all data' }).filter({ has: page.getByLabel('Current password') })
  await exportCheck.getByLabel('Current password').fill(user.password)
  await exportCheck.getByRole('button', { name: 'Export', exact: true }).click()

  await expect(range.getByText('Nothing was downloaded: this export is too large, so please choose a shorter range')).toBeVisible()
  await expect(exportCheck).toHaveCount(0)
  // The range chosen before stays, so it can be shortened from where it was
  await expect(range.getByRole('checkbox', { name: 'Export all' })).not.toBeChecked()
  await expect(page.getByText('Nothing was downloaded', { exact: false })).toHaveCount(1)
})

test('warns about the bank sync provider charges for a user with a connection where new banks cannot be linked', async ({ page, request }) => {
  const user = await signUpUser(request)
  // No provider is offered, so Settings has no bank section of its own to load the connections
  await page.route(`${API_BASE_URL}/bank-sync/providers`, (route) => route.fulfill({ json: { may_link: true, linkable_account_types: [], sync_running: true, providers: [] } }))
  // Answered here in place of a connection kept from when a provider was offered
  await page.route(`${API_BASE_URL}/bank-sync/connections`, (route) => route.fulfill({ json: [{ id: 'connection-1' }] }))
  await logInViaApi(page, user)
  await openPage(page, '/settings#import-rules')
  await expect(page.locator('#import-rules')).toBeVisible()
  await expect(page.locator('#bank-connections')).toHaveCount(0)
  await openPage(page, '/settings')

  await page.locator('#delete-profile').getByRole('button', { name: 'Delete profile', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete your profile and all your data?' })
  await expect(dialog.getByText('Your subscriptions and related charges with the bank sync provider will not be cancelled automatically.', { exact: false })).toBeVisible()
})

test('shows the deletion under way when it returns from the provider sign-in', async ({ page, request }) => {
  const user = await signUpUser(request)
  await stubLinkedProviders(page, ['stub-provider'])
  // The reauth is stubbed end to end, with the provider's page replaced by its return to the app
  await page.route(`${API_BASE_URL}/auth/oidc/reauth`, (route) => route.fulfill({
    json: { authorization_url: `${BASE_URL}/auth/oidc/callback?code=stub-code&state=stub-state` },
  }))
  await page.route(`${API_BASE_URL}/auth/oidc/reauth/callback`, (route) => route.fulfill({ status: 204 }))
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(DELETE_URL, async (route) => {
    await held
    await route.fulfill({ json: { deletion_due_at: null } })
  })
  await logInViaApi(page, user)
  await openPage(page, '/settings')

  await page.locator('#delete-profile').getByRole('button', { name: 'Delete profile', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete your profile and all your data?' })
  await dialog.getByRole('textbox').fill('delete')
  await dialog.getByRole('button', { name: 'Delete profile', exact: true }).click()

  const pending = page.locator('#delete-profile').getByRole('button', { name: 'Deleting profile', exact: true })
  await expect(pending).toHaveAttribute('aria-busy', 'true')
  release()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('status').filter({ hasText: 'Your profile and data were deleted.' })).toBeVisible()
})

const CANCEL_URL = `${API_BASE_URL}/auth/profile/delete/cancel`
// Any length does, since the server answers it and the suite never sets one
const STUBBED_WAIT_DAYS = 21
const STUBBED_WAIT_SECONDS = STUBBED_WAIT_DAYS * 24 * 60 * 60

/**
 * Answers the account's linked providers with a waiting period added to the real answer
 */
async function stubDeletionWait(page: Page, waitSeconds: number) {
  await page.route(`${API_BASE_URL}/auth/oidc/identities`, async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    body.profile_deletion_wait_seconds = waitSeconds
    await route.fulfill({ response, json: body })
  })
}

/**
 * Marks the signed-in user as waiting for a deletion due in the given number of days, on every refresh
 * answer until the test sets `waiting` to false, and keeps the user the app last received for the cancel
 * route to answer with
 *
 * @returns The due day as the app writes it, such as Oct 5, 2026, and the state the test reads and sets
 */
async function stubScheduledDeletion(page: Page, days: number) {
  const state: { waiting: boolean; lastUser: Record<string, unknown> | null } = { waiting: true, lastUser: null }
  // Midday in Toronto, so the due time falls on the same day wherever the suite runs
  const day = daysFromTodayInTestTimezone(days)
  const dueAt = `${day}T17:00:00Z`
  const hold = async (route: Route) => {
    const response = await route.fetch()
    const body = await response.json()
    body.user.deletion_due_at = state.waiting ? dueAt : null
    state.lastUser = body.user
    await route.fulfill({ response, json: body })
  }
  await page.route(`${API_BASE_URL}/auth/refresh`, hold)
  return { dueLabel: formatDateLabel(day), state }
}

test('names the date a waiting deletion runs in the dialogue and on the sign-in screen', async ({ page, request }) => {
  const now = new Date()
  await pinToday(page, now)
  const user = await signUpUser(request)
  await stubDeletionWait(page, STUBBED_WAIT_SECONDS)
  // The app counts the wait as elapsed time, so a daylight saving change inside it can end it on a different day
  const day = todayInTestTimezone(new Date(now.getTime() + STUBBED_WAIT_SECONDS * 1000))
  const date = formatDateLabel(day)
  // The sign-in screen names the time the server scheduled. The suite's own server has no wait set, so it is answered here
  await page.route(DELETE_URL, (route) => route.fulfill({ json: { deletion_due_at: `${day}T17:00:00Z` } }))
  await logInViaApi(page, user)
  await openPage(page, '/settings')

  await page.locator('#delete-profile').getByRole('button', { name: 'Delete profile', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete your profile and all your data?' })
  await expect(dialog.getByText(`Your profile and data will be deleted on ${date}. Until then, you can sign in and cancel.`)).toBeVisible()
  await expect(dialog.getByText('This will permanently delete all your data and is irrevocable.')).toHaveCount(0)

  await dialog.getByRole('textbox').fill('delete')
  await dialog.getByRole('button', { name: 'Delete profile', exact: true }).click()
  const stepUp = page.getByRole('dialog', { name: 'Delete profile' })
  await stepUp.getByLabel('Current password').fill(user.password)
  await stepUp.getByRole('button', { name: 'Delete profile', exact: true }).click()

  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('status').filter({ hasText: `Your profile will be deleted on ${date}. Please sign in and cancel before then.` })).toBeVisible()
  await expect(page.getByText('Your profile and data were deleted.')).toHaveCount(0)
})

test('holds a profile waiting to be deleted to the cancel screen, and cancelling returns the app', async ({ page, request }) => {
  const user = await signUpUser(request)
  const { dueLabel, state } = await stubScheduledDeletion(page, STUBBED_WAIT_DAYS)
  await page.route(CANCEL_URL, async (route) => {
    state.waiting = false
    await route.fulfill({ json: { ...state.lastUser, deletion_due_at: null } })
  })
  await logInViaApi(page, user)
  await page.goto('/')

  await test.step('shows only the date, Cancel deletion and Sign out', async () => {
    await expect(page.getByRole('heading', { name: 'Your profile is scheduled for deletion' })).toBeVisible()
    await expect(page.getByText(`Your profile and data will be deleted on ${dueLabel}.`)).toBeVisible()
    await expect(page.getByRole('button')).toHaveText(['Cancel deletion', 'Sign out'])
    await expect(page.getByRole('navigation', { name: 'Primary' })).toHaveCount(0)
    await expect(page.getByRole('main')).toHaveCount(0)
  })

  await test.step('cancelling shows the toast and brings the app back', async () => {
    await page.getByRole('button', { name: 'Cancel deletion', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Deletion cancelled' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Your profile is scheduled for deletion' })).toHaveCount(0)
    await waitForPageReady(page)
  })
})

test('turns Cancel deletion into a spinner while the cancel runs, and back when it fails', async ({ page, request }) => {
  const user = await signUpUser(request)
  await stubScheduledDeletion(page, STUBBED_WAIT_DAYS)
  await logInViaApi(page, user)
  await page.goto('/')

  const button = page.getByRole('button', { name: 'Cancel deletion', exact: true })
  await checkSubmitTransition(page, button, 'Cancel deletion', { method: 'POST', path: '/auth/profile/delete/cancel' })
})

test('signs out from the cancel screen', async ({ page, request }) => {
  const user = await signUpUser(request)
  await stubScheduledDeletion(page, STUBBED_WAIT_DAYS)
  await logInViaApi(page, user)
  await page.goto('/')

  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible()
})

test('shows why a cancel that came too late failed and signs the user out', async ({ page, request }) => {
  const user = await signUpUser(request)
  await stubScheduledDeletion(page, STUBBED_WAIT_DAYS)
  // The server's own answer to a cancel made after the due time
  const detail = 'Your profile is already being deleted, so the deletion can no longer be cancelled'
  await page.route(CANCEL_URL, (route) => route.fulfill({ status: 409, json: { detail } }))
  await logInViaApi(page, user)
  await page.goto('/')

  await page.getByRole('button', { name: 'Cancel deletion', exact: true }).click()
  await expect(page.getByText(detail)).toBeVisible()
  await expect(page).toHaveURL(/\/login$/)
})
