/**
 * Guards the ways out of the "Confirm it's you" check. It once had no Cancel at all, and no close button from
 * 1050px wide, so on a computer only Escape or a click outside closed it. Cancel and Close each close it without
 * acting. A step with one action beside Cancel puts an action that ends something first and Cancel last, and a
 * step that also offers Back puts the action across the top with Back and Cancel under it
 */
import { expect, test, type Locator } from '@playwright/test'

import { signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { countEmailsTo, waitForEmailChangeLink } from '../support/mail'
import { openSecurityFields } from '../support/settings'
import { API_BASE_URL, BASE_URL } from '../support/target'

// Runs on desktop only: below 1050px the close button already showed, and step-up-phone-layout.spec.ts covers
// the footer's halves on a phone, for a step that leads on and for one that runs the action

test('closes the email check with Cancel and with Close, sending nothing until it is confirmed', async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  const newEmail = `e2e-${crypto.randomUUID()}@example.com`
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')

  const card = page.locator('#security')
  const field = card.getByLabel('Email', { exact: true })
  const save = card.getByRole('button', { name: 'Save', exact: true })
  const dialog = page.getByRole('dialog', { name: "Confirm it's you" })
  await openSecurityFields(card, { password: false })
  await field.fill(newEmail)

  for (const way of ['Cancel', 'Close']) {
    await test.step(`${way} closes the check and keeps the typed address`, async () => {
      await save.click()
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button', { name: way, exact: true }).click()
      await expect(dialog).toHaveCount(0)
      await expect(field).toHaveValue(newEmail)
    })
  }

  // The confirmed send comes after both closes, so once its email is in, any email they had sent would be too
  await save.click()
  const password = dialog.getByLabel('Current password')
  const send = dialog.getByRole('button', { name: 'Send email' })
  await password.fill(user.password)
  // Cancel and Send email sit at the two edges of the footer, along the field's edges, with Send email on
  // the right since sending ends nothing
  await expectOrder(dialog.getByRole('button', { name: 'Cancel', exact: true }), send)
  await expect
    .poll(async () => {
      const [sendBox, passwordBox, cancelBox] = await Promise.all([
        send.boundingBox(),
        password.boundingBox(),
        dialog.getByRole('button', { name: 'Cancel', exact: true }).boundingBox(),
      ])
      return {
        leftEdgesMeet: Math.abs(cancelBox!.x - passwordBox!.x) < 0.5,
        rightEdgesMeet: Math.abs(sendBox!.x + sendBox!.width - (passwordBox!.x + passwordBox!.width)) < 0.5,
      }
    })
    .toEqual({ leftEdgesMeet: true, rightEdgesMeet: true })
  await send.click()
  await waitForEmailChangeLink(newEmail)
  expect(await countEmailsTo(newEmail)).toBe(1)
})

test('puts Sign out first and Cancel last in the check before signing out other devices', async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')

  await page.locator('#security').getByRole('button', { name: 'Sign out of all other devices' }).click()
  const dialog = page.getByRole('dialog', { name: 'Sign out of all other devices' })
  const signOut = dialog.getByRole('button', { name: 'Sign out', exact: true })
  const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true })
  await expect(signOut).toBeVisible()
  await expectOrder(signOut, cancel)
  // Sign out and Cancel sit at the two edges of the footer, along the field's edges. Polled, since the panel
  // scales in as it opens
  await expect
    .poll(async () => {
      const [signOutBox, cancelBox, fieldBox] = await Promise.all([
        signOut.boundingBox(),
        cancel.boundingBox(),
        dialog.getByLabel('Current password').boundingBox(),
      ])
      return {
        leftEdgesMeet: Math.abs(signOutBox!.x - fieldBox!.x) < 0.5,
        rightEdgesMeet: Math.abs(cancelBox!.x + cancelBox!.width - (fieldBox!.x + fieldBox!.width)) < 0.5,
      }
    })
    .toEqual({ leftEdgesMeet: true, rightEdgesMeet: true })
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeVisible()
  await cancel.click()
  await expect(dialog).toHaveCount(0)
})

test('holds Cancel and Close off while the check runs, then closes once it passes', async ({ page, request }) => {
  const user = await signUpUser(request)
  const newEmail = `e2e-${crypto.randomUUID()}@example.com`
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')

  const card = page.locator('#security')
  await openSecurityFields(card, { password: false })
  await card.getByLabel('Email', { exact: true }).fill(newEmail)
  await card.getByRole('button', { name: 'Save', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: "Confirm it's you" })
  await dialog.getByLabel('Current password').fill(user.password)

  // The request is held until the buttons are read, so the check is still running when they are
  let releaseRequest = () => {}
  const held = new Promise<void>((resolve) => {
    releaseRequest = resolve
  })
  await page.route(`${API_BASE_URL}/auth/email/change`, async (route) => {
    await held
    await route.continue()
  })
  await dialog.getByRole('button', { name: 'Send email' }).click()

  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled()
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeDisabled()
  releaseRequest()
  await expect(dialog).toHaveCount(0)
  await waitForEmailChangeLink(newEmail)
})

test('lays the code and recovery steps out with the action on top and Back beside Cancel under it', async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  // Report an authenticator as on, so the check asks for a code without the account needing a real factor
  await page.route(`${API_BASE_URL}/auth/2fa/status`, (route) => route.fulfill({ json: { totp_enabled: true } }))
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')
  await page.locator('#security').getByRole('button', { name: 'Manage' }).click()
  await page.getByRole('button', { name: 'Disable' }).click()

  const check = page.getByRole('dialog', { name: 'Turn off two-factor authentication' })
  await check.getByLabel('Current password').fill(user.password)

  await test.step('the password step only leads on, so Cancel comes first and Continue last', async () => {
    await expectOrder(check.getByRole('button', { name: 'Cancel', exact: true }), check.getByRole('button', { name: 'Continue' }))
    await check.getByRole('button', { name: 'Continue' }).click()
  })

  await test.step('the code step puts Turn off above Back and Cancel, Back left of Cancel', async () => {
    const turnOff = check.getByRole('button', { name: 'Turn off', exact: true })
    await expect(check.getByLabel('One-time code')).toBeVisible()
    // The step before stays drawn while it fades out, its own Cancel with it
    await expect(check.getByRole('button', { name: 'Continue' })).toHaveCount(0)
    await expectOrder(
      check.getByRole('button', { name: 'Back', exact: true }),
      check.getByRole('button', { name: 'Cancel', exact: true }),
    )
    // The link sits in the body above the footer, and Turn off spans the footer's top row. Polled, since the panel
    // eases to the new step's height
    await expect
      .poll(async () => {
        const [lostBox, turnOffBox, backBox] = await Promise.all([
          check.getByRole('button', { name: 'Lost your authenticator?' }).boundingBox(),
          turnOff.boundingBox(),
          check.getByRole('button', { name: 'Back', exact: true }).boundingBox(),
        ])
        return lostBox!.y + lostBox!.height < turnOffBox!.y && turnOffBox!.y + turnOffBox!.height < backBox!.y
      })
      .toBe(true)
    await check.getByRole('button', { name: 'Lost your authenticator?' }).click()
  })

  await test.step('the recovery step puts Back left of Cancel, and Cancel closes the check', async () => {
    // Where Sign out to recover sits is checked at every size in the step-up phone layout spec
    const cancel = check.getByRole('button', { name: 'Cancel', exact: true })
    await expect(check.getByRole('button', { name: 'Turn off', exact: true })).toHaveCount(0)
    await expectOrder(check.getByRole('button', { name: 'Back', exact: true }), cancel)
    await cancel.click()
    await expect(check).toHaveCount(0)
  })
})

test('puts Regenerate on top of the code step, with Back and Cancel under it', async ({ page, request }) => {
  const user = await signUpUser(request)
  // Report an authenticator as on, so the check asks for a code without the account needing a real factor
  await page.route(`${API_BASE_URL}/auth/2fa/status`, (route) => route.fulfill({ json: { totp_enabled: true } }))
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')
  await page.locator('#security').getByRole('button', { name: 'Manage' }).click()
  await page.getByRole('button', { name: 'Regenerate', exact: true }).click()

  const check = page.getByRole('dialog', { name: 'Regenerate recovery codes' })
  await check.getByLabel('Current password').fill(user.password)
  await check.getByRole('button', { name: 'Continue' }).click()
  await expect(check.getByLabel('One-time code')).toBeVisible()
  // The step before stays drawn while it fades out, its own Cancel with it
  await expect(check.getByRole('button', { name: 'Continue' })).toHaveCount(0)
  // Regenerate spans the footer's top row, with Back and Cancel under it. Polled, since the panel eases to the new
  // step's height
  await expectOrder(
    check.getByRole('button', { name: 'Back', exact: true }),
    check.getByRole('button', { name: 'Cancel', exact: true }),
  )
  await expect
    .poll(async () => {
      const [regenerateBox, cancelBox] = await Promise.all([
        check.getByRole('button', { name: 'Regenerate', exact: true }).boundingBox(),
        check.getByRole('button', { name: 'Cancel', exact: true }).boundingBox(),
      ])
      return regenerateBox!.y + regenerateBox!.height < cancelBox!.y
    })
    .toBe(true)
})

test('gives a check that only a passkey can pass a footer holding only Back and Cancel', async ({ page, request }) => {
  const user = await signUpUser(request)
  // One passkey and no authenticator, so the code step offers the passkey alone
  await page.route(`${API_BASE_URL}/auth/passkeys`, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          json: [{ id: 'stub-passkey', name: 'Laptop', created_at: '2026-01-01T00:00:00Z', last_used_at: null }],
        })
      : route.continue(),
  )
  await page.route(`${API_BASE_URL}/auth/passkeys/config`, (route) =>
    route.fulfill({ json: { rp_id: new URL(BASE_URL).hostname } }),
  )
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')

  const card = page.locator('#security')
  await openSecurityFields(card, { password: false })
  await card.getByLabel('Email', { exact: true }).fill(`e2e-${crypto.randomUUID()}@example.com`)
  await card.getByRole('button', { name: 'Save', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: "Confirm it's you" })
  await dialog.getByLabel('Current password').fill(user.password)
  await dialog.getByRole('button', { name: 'Continue' }).click()

  await expect(dialog.getByRole('button', { name: 'Verify with a passkey' })).toBeVisible()
  await expect(dialog.locator('.app-modal-footer').getByRole('button')).toHaveText(['Back', 'Cancel'])
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(dialog).toHaveCount(0)
})

/** Expects the first button to sit left of the second on one row, polled since the panel scales in as it opens */
async function expectOrder(first: Locator, second: Locator) {
  await expect
    .poll(async () => {
      const [firstBox, secondBox] = await Promise.all([first.boundingBox(), second.boundingBox()])
      return Math.abs(firstBox!.y - secondBox!.y) < 1 && firstBox!.x + firstBox!.width <= secondBox!.x
    })
    .toBe(true)
}
