/**
 * Guards changing the account email from the Security card: Save asks for the password, the new address
 * is emailed a link, opening it in the signed-in browser and clicking Confirm email changes the address
 * and signs the browser out, and from then on only the new address logs in. Current password filled in beside
 * the new address once held Save off as if it were a password change, and the sent notice once showed below the
 * whole card, out of view. The pop-up at the bottom right now shows it. It also guards both cases, a new
 * password typed beside the address holding Save off, a wrong password keeping the dialogue open, a request past
 * the daily cap refused on the field, a spent link's invalid view, a browser holding another account staying
 * signed in, and a passwordless account sending the request on its return
 */
import { expect, type Locator, test } from '@playwright/test'

import { asUser, signUpUser } from '../support/api'
import { expectSignedIn, logIn, logInViaApi, nextFrame, openPage } from '../support/app'
import { stubLinkedProviders } from '../support/linkedProviders'
import { countEmailsTo, waitForEmailChangeLink } from '../support/mail'
import { openSecurityFields } from '../support/settings'
import { API_BASE_URL, BASE_URL } from '../support/target'

/**
 * Opens the Security list's Email field, and the password fields unless the account has no password. Each
 * row shows only its state until its button is pressed
 */
async function openSecurityFields(card: Locator, { password = true }: { password?: boolean } = {}) {
  await card.getByRole('button', { name: 'Edit', exact: true }).click()
  if (password) await card.getByRole('button', { name: 'Change', exact: true }).click()
}

// Runs on desktop only: the card, its dialogue and the confirm page behave the same at every size. The sent
// notice's place is the exception, and its test sets each width it checks

const COMPUTER_SIZE = { width: 1280, height: 800 }
const PHONE_SIZE = { width: 390, height: 844 }

test('changes the email through the Security card and the emailed link', async ({ page, request }) => {
  const user = await signUpUser(request)
  const newEmail = `e2e-${crypto.randomUUID()}@example.com`
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')

  const card = page.locator('#security')
  await openSecurityFields(card)
  await card.getByLabel('Email', { exact: true }).fill(newEmail)
  await card.getByRole('button', { name: 'Save', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: "Confirm it's you" })
  await dialog.getByLabel('Current password').fill(user.password)
  await dialog.getByRole('button', { name: 'Send email' }).click()

  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('status').filter({ hasText: 'sent a confirmation email' })).toHaveText(
    `We've sent a confirmation email to ${newEmail}. Please confirm your email using the link included in the email.`,
  )
  // The address on the account stays as it was until the link is used
  await expect(card.getByText(user.email, { exact: true })).toBeVisible()

  // The requester usually opens the link in the browser they asked from, so it is opened signed in. The
  // page only asks, since a mail scanner opening the link must not spend it
  await page.goto(await waitForEmailChangeLink(newEmail))
  await expect(page.getByRole('heading', { name: 'Confirm your new email' })).toBeVisible()
  await page.getByRole('button', { name: 'Confirm email' }).click()
  await expect(page.getByRole('heading', { name: 'Email changed' })).toBeVisible()
  await expect(page.getByText(`Your email is now ${newEmail}. Please log in with it.`)).toBeVisible()

  // Every session ended, this browser's included, so the login page shows instead of sending the browser home
  await page.getByRole('link', { name: 'Log in' }).click()
  await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible()

  await page.getByLabel('Email').fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill(user.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await expect(page.getByText('Incorrect email or password. Please try again.')).toBeVisible()

  await logIn(page, { ...user, email: newEmail })
  await expectSignedIn(page)
})

test('sends an email change with Current password filled in beside it, then closes the emptied password fields', async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  const newEmail = `e2e-${crypto.randomUUID()}@example.com`
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')

  const card = page.locator('#security')
  await openSecurityFields(card)
  const currentPassword = card.getByLabel('Current password')
  await card.getByLabel('Email', { exact: true }).fill(newEmail)
  await currentPassword.fill(user.password)
  // A lone Current password is not a password change, so Save is open for the email
  const save = card.getByRole('button', { name: 'Save', exact: true })
  await expect(save).not.toHaveAttribute('aria-disabled', 'true')
  await save.click()
  const dialog = page.getByRole('dialog', { name: "Confirm it's you" })

  // A refused check sends nothing, so the card keeps what was typed in it
  await dialog.getByLabel('Current password').fill('WrongPassw0rd!')
  await dialog.getByRole('button', { name: 'Send email' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Your password was incorrect.')
  await expect(currentPassword).toHaveValue(user.password)

  await dialog.getByLabel('Current password').fill(user.password)
  await dialog.getByRole('button', { name: 'Send email' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('status').filter({ hasText: 'sent a confirmation email' })).toBeVisible()
  await expect(currentPassword).toHaveCount(0)
  await waitForEmailChangeLink(newEmail)
})

test('holds an email change off while a new password is typed beside it, and sends nothing', async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  const newEmail = `e2e-${crypto.randomUUID()}@example.com`
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')

  const card = page.locator('#security')
  await openSecurityFields(card)
  const save = card.getByRole('button', { name: 'Save', exact: true })
  await card.getByLabel('Email', { exact: true }).fill(newEmail)
  await card.getByLabel('Current password').fill(user.password)
  await expect(save).not.toHaveAttribute('aria-disabled', 'true')

  // Either new password field alone starts a password change
  for (const label of ['New password', 'Confirm new password']) {
    await test.step(`${label} holds the email change off`, async () => {
      const passwordField = card.getByLabel(label, { exact: true })
      await passwordField.fill('An0ther-Passw0rd!')
      await expect(save).toHaveAttribute('aria-disabled', 'true')
      await expect(save).toHaveAccessibleDescription('Save the email and the password changes one at a time')
      await save.click({ force: true })
      await nextFrame(page)
      await expect(page.getByRole('dialog', { name: "Confirm it's you" })).toHaveCount(0)
      await passwordField.fill('')
      await expect(save).not.toHaveAttribute('aria-disabled', 'true')
    })
  }
  expect(await countEmailsTo(newEmail)).toBe(0)
})

for (const size of [COMPUTER_SIZE, PHONE_SIZE]) {
  test(`shows the sent notice in the pop-up at the bottom of the screen, in view, at ${size.width}px`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize(size)
    const user = await signUpUser(request)
    const newEmail = `e2e-${crypto.randomUUID()}@example.com`
    await logInViaApi(page, user)
    await openPage(page, '/settings#security')

    const card = page.locator('#security')
    await openSecurityFields(card)
    await card.getByLabel('Email', { exact: true }).fill(newEmail)
    await card.getByRole('button', { name: 'Save', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: "Confirm it's you" })
    await dialog.getByLabel('Current password').fill(user.password)
    await dialog.getByRole('button', { name: 'Send email' }).click()
    await expect(dialog).toHaveCount(0)

    // The pop-up sits whole in the screen's bottom half
    const notice = page.getByRole('status').filter({ hasText: 'sent a confirmation email' })
    await expect(notice).toHaveText(
      `We've sent a confirmation email to ${newEmail}. Please confirm your email using the link included in the email.`,
    )
    await expect(notice).toBeInViewport({ ratio: 1 })
    await expect.poll(async () => (await notice.boundingBox())!.y > size.height / 2).toBe(true)
  })
}

test('keeps the dialogue open with its error after a wrong password, then sends once the right one is typed', async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  const newEmail = `e2e-${crypto.randomUUID()}@example.com`
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')

  const card = page.locator('#security')
  await openSecurityFields(card)
  const field = card.getByLabel('Email', { exact: true })
  await field.fill(newEmail)
  await card.getByRole('button', { name: 'Save', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: "Confirm it's you" })
  await dialog.getByLabel('Current password').fill('WrongPassw0rd!')
  await dialog.getByRole('button', { name: 'Send email' }).click()

  await expect(dialog.getByRole('alert')).toContainText('Your password was incorrect.')
  await expect(dialog).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: 'sent a confirmation email' })).toHaveCount(0)

  await dialog.getByLabel('Current password').fill(user.password)
  await dialog.getByRole('button', { name: 'Send email' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('status').filter({ hasText: 'sent a confirmation email' })).toBeVisible()
})

test('refuses the own address typed with its domain in capitals, on the field, and sends no email', async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  const [local, domain] = user.email.split('@')
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')
  const mailBefore = await countEmailsTo(user.email)

  const card = page.locator('#security')
  await openSecurityFields(card)
  const field = card.getByLabel('Email', { exact: true })
  await field.fill(`${local}@${domain.toUpperCase()}`)
  await card.getByRole('button', { name: 'Save', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: "Confirm it's you" })
  await dialog.getByLabel('Current password').fill(user.password)
  await dialog.getByRole('button', { name: 'Send email' }).click()

  // The server reads the address as the account's own, so the refusal lands on the field, not in the dialogue
  await expect(dialog).toHaveCount(0)
  await expect(field).toHaveAttribute('aria-invalid', 'true')
  await expect(card.getByText('This is already your email address. Please enter a different one')).toBeVisible()
  expect(await countEmailsTo(user.email)).toBe(mailBefore)
})

test('refuses a request past the daily cap on the field, and sends no email', async ({ page, request }) => {
  const user = await signUpUser(request)
  // The default cap allows three requests a day
  for (let index = 0; index < 3; index++) {
    const asked = await request.post(`${API_BASE_URL}/auth/email/change`, {
      headers: asUser(user),
      data: { new_email: `e2e-${crypto.randomUUID()}@example.com`, step_up: { password: user.password } },
    })
    expect(asked.status()).toBe(204)
  }
  const newEmail = `e2e-${crypto.randomUUID()}@example.com`
  // The page is told the action is open, as an out of date answer would, so the press reaches the server and its own
  // refusal is what lands on the field
  await page.route('**/me/action-status?*', (route) =>
    route.fulfill({ json: { actions: { change_email: { open: true, reason: null, reopens_at: null } } } }),
  )
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')

  const card = page.locator('#security')
  await openSecurityFields(card)
  const field = card.getByLabel('Email', { exact: true })
  await field.fill(newEmail)
  await card.getByRole('button', { name: 'Save', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: "Confirm it's you" })
  await dialog.getByLabel('Current password').fill(user.password)
  await dialog.getByRole('button', { name: 'Send email' }).click()

  // Another password would not change the answer, so the refusal lands on the field, not in the dialogue
  await expect(dialog).toHaveCount(0)
  await expect(field).toHaveAttribute('aria-invalid', 'true')
  await expect(card.getByText(/^You can change your email address again on \w{3} \d{1,2}, \d{4}$/)).toBeVisible()
  expect(await countEmailsTo(newEmail)).toBe(0)
})

test('greys out Save past the daily cap with the cap sentence, and sends no email', async ({ page, request }) => {
  const user = await signUpUser(request)
  for (let index = 0; index < 3; index++) {
    const asked = await request.post(`${API_BASE_URL}/auth/email/change`, {
      headers: asUser(user),
      data: { new_email: `e2e-${crypto.randomUUID()}@example.com`, step_up: { password: user.password } },
    })
    expect(asked.status()).toBe(204)
  }
  const newEmail = `e2e-${crypto.randomUUID()}@example.com`
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')

  const card = page.locator('#security')
  await openSecurityFields(card)
  await card.getByLabel('Email', { exact: true }).fill(newEmail)
  const save = card.getByRole('button', { name: 'Save', exact: true })
  await expect(save).toHaveAttribute('aria-disabled', 'true')
  await expect(save).toHaveAccessibleDescription(/^You can change your email address again on \w{3} \d{1,2}, \d{4}$/)

  // A press does nothing, so no password dialogue opens and no email goes out
  await save.click({ force: true })
  await nextFrame(page)
  await expect(page.getByRole('dialog', { name: "Confirm it's you" })).toHaveCount(0)
  expect(await countEmailsTo(newEmail)).toBe(0)
})

test('shows the invalid view for a link that is no longer valid', async ({ page, request }) => {
  const user = await signUpUser(request)
  const newEmail = `e2e-${crypto.randomUUID()}@example.com`
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')

  const card = page.locator('#security')
  await openSecurityFields(card)
  await card.getByLabel('Email', { exact: true }).fill(newEmail)
  await card.getByRole('button', { name: 'Save', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: "Confirm it's you" })
  await dialog.getByLabel('Current password').fill(user.password)
  await dialog.getByRole('button', { name: 'Send email' }).click()
  await expect(dialog).toHaveCount(0)

  // The link works once, so the second opening finds it spent
  const link = await waitForEmailChangeLink(newEmail)
  await page.goto(link)
  await page.getByRole('button', { name: 'Confirm email' }).click()
  await expect(page.getByRole('heading', { name: 'Email changed' })).toBeVisible()
  await page.goto(link)
  await page.getByRole('button', { name: 'Confirm email' }).click()

  await expect(page.getByRole('heading', { name: 'Link not valid' })).toBeVisible()
  await expect(
    page.getByText(
      'This confirmation link is invalid or has expired, or the email is unavailable. Please try again.',
    ),
  ).toBeVisible()
})

test('keeps the app usable after a spent link is opened again in a browser signed in with the new address', async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  const newEmail = `e2e-${crypto.randomUUID()}@example.com`
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')

  const card = page.locator('#security')
  await openSecurityFields(card)
  await card.getByLabel('Email', { exact: true }).fill(newEmail)
  await card.getByRole('button', { name: 'Save', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: "Confirm it's you" })
  await dialog.getByLabel('Current password').fill(user.password)
  await dialog.getByRole('button', { name: 'Send email' }).click()
  await expect(dialog).toHaveCount(0)

  const link = await waitForEmailChangeLink(newEmail)
  await page.goto(link)
  await page.getByRole('button', { name: 'Confirm email' }).click()
  await expect(page.getByRole('heading', { name: 'Email changed' })).toBeVisible()
  await logIn(page, { ...user, email: newEmail })
  await expectSignedIn(page)

  // The same link, now spent, is opened in the browser that holds the account's new session
  await page.goto(link)
  await page.getByRole('button', { name: 'Confirm email' }).click()
  await expect(page.getByRole('heading', { name: 'Link not valid' })).toBeVisible()

  // The session still works, so the app opens instead of staying on its loading screen
  await openPage(page, '/settings#security')
  await expect(page.locator('#security').getByText(newEmail, { exact: true })).toBeVisible()
})

test('leaves a browser signed in as another account signed in after it confirms someone else’s link', async ({
  page,
  request,
}) => {
  const owner = await signUpUser(request)
  const bystander = await signUpUser(request)
  const newEmail = `e2e-${crypto.randomUUID()}@example.com`
  const response = await request.post(`${API_BASE_URL}/auth/email/change`, {
    headers: asUser(owner),
    data: { new_email: newEmail, step_up: { password: owner.password } },
  })
  expect(response.status()).toBe(204)

  await logInViaApi(page, bystander)
  await page.goto(await waitForEmailChangeLink(newEmail))
  await page.getByRole('button', { name: 'Confirm email' }).click()
  await expect(page.getByRole('heading', { name: 'Email changed' })).toBeVisible()

  // The link was for another account, so this browser's own session still works
  await openPage(page, '/settings#security')
  await expect(page.locator('#security').getByText(bystander.email, { exact: true })).toBeVisible()
})

test('sends the request once a passwordless account returns from its provider', async ({ page, request }) => {
  const user = await signUpUser(request)
  const newEmail = `e2e-${crypto.randomUUID()}@example.com`
  const sent: string[] = []

  // The provider is stubbed end to end, as in the sign-out spec, with its page replaced by its return to the app
  await stubLinkedProviders(page, ['stub-provider'])
  await page.route(`${API_BASE_URL}/auth/oidc/reauth`, (route) =>
    route.fulfill({ json: { authorization_url: `${BASE_URL}/auth/oidc/callback?code=stub-code&state=stub-state` } }),
  )
  await page.route(`${API_BASE_URL}/auth/oidc/reauth/callback`, (route) => route.fulfill({ status: 204 }))
  await page.route(`${API_BASE_URL}/auth/email/change`, (route) => {
    sent.push(route.request().postData() ?? '')
    return route.fulfill({ status: 204 })
  })

  await logInViaApi(page, user)
  await openPage(page, '/settings#security')
  const card = page.locator('#security')
  await openSecurityFields(card, { password: false })
  await card.getByLabel('Email', { exact: true }).fill(newEmail)
  await card.getByRole('button', { name: 'Save', exact: true }).click()

  await expect(page.getByRole('status').filter({ hasText: 'sent a confirmation email' })).toHaveText(
    `We've sent a confirmation email to ${newEmail}. Please confirm your email using the link included in the email.`,
  )
  expect(sent).toHaveLength(1)
  expect(JSON.parse(sent[0])).toEqual({ new_email: newEmail })
})
