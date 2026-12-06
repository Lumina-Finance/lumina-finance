import { expect, test, type Locator } from '@playwright/test'

import { signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { AT_EVERY_SIZE } from '../support/sizes'
import { API_BASE_URL } from '../support/target'

// Runs at every size: below 1050px wide the step-up modal fills the screen and takes the form modals'
// layout, and from 1050px up it is the compact railed dialog

const FULLSCREEN_BELOW_PX = 1050

test('lays the step-up password step out like the form modals below 1050px', AT_EVERY_SIZE, async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')
  await page.locator('#security').getByRole('button', { name: 'Manage' }).click()
  await page.getByRole('button', { name: 'Enable' }).click()

  const modal = page.getByRole('dialog', { name: 'Turn on two-factor authentication' })
  const eyebrow = modal.locator('.app-modal-phone-eyebrow')
  const field = modal.getByLabel('Current password')
  const next = modal.getByRole('button', { name: 'Continue' })
  const cancel = modal.getByRole('button', { name: 'Cancel' })
  await expect(field).toBeVisible()

  if (page.viewportSize()!.width >= FULLSCREEN_BELOW_PX) {
    await expect(eyebrow).toBeHidden()
    return
  }

  // Polled, since the panel scales in as it opens
  const readLayout = async () => {
    const [panel, eyebrowBox, fieldBox, nextBox, cancelBox] = await Promise.all([
      modal.boundingBox(), eyebrow.boundingBox(), field.boundingBox(), next.boundingBox(), cancel.boundingBox(),
    ])
    return {
      eyebrowAboveField: eyebrowBox !== null && eyebrowBox.y + eyebrowBox.height < fieldBox!.y,
      // The action sits at the bottom of the screen, so the gap above it is the body, not a reserved room
      nextAtScreenBottom: Math.abs(panel!.y + panel!.height - (nextBox!.y + nextBox!.height)) < 40,
      // Cancel and Continue share the footer's row in halves, Cancel first, as the form modals' footers do
      cancelBesideNext: Math.abs(cancelBox!.y - nextBox!.y) < 1 && cancelBox!.x < nextBox!.x,
      halves: Math.abs(cancelBox!.width - nextBox!.width) < 1,
    }
  }
  await expect
    .poll(readLayout)
    .toEqual({ eyebrowAboveField: true, nextAtScreenBottom: true, cancelBesideNext: true, halves: true })
})

test('splits a check that runs its action in halves below 1050px, the action first', AT_EVERY_SIZE, async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')
  await page.locator('#security').getByRole('button', { name: 'Sign out of all other devices' }).click()

  const modal = page.getByRole('dialog', { name: 'Sign out of all other devices' })
  const signOut = modal.getByRole('button', { name: 'Sign out', exact: true })
  const cancel = modal.getByRole('button', { name: 'Cancel', exact: true })
  await expect(signOut).toBeVisible()
  if (page.viewportSize()!.width >= FULLSCREEN_BELOW_PX) return

  // Polled, since the panel scales in as it opens
  const readLayout = async () => {
    const [signOutBox, cancelBox] = await Promise.all([signOut.boundingBox(), cancel.boundingBox()])
    return {
      signOutBesideCancel: Math.abs(signOutBox!.y - cancelBox!.y) < 1 && signOutBox!.x < cancelBox!.x,
      halves: Math.abs(signOutBox!.width - cancelBox!.width) < 1,
    }
  }
  await expect.poll(readLayout).toEqual({ signOutBesideCancel: true, halves: true })
})

test('keeps the code and recovery steps\' buttons at the bottom below 1050px, with Back beside Cancel at every size', AT_EVERY_SIZE, async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  // Report an authenticator as on, so the check reaches its code step without the account needing a real factor
  await page.route(`${API_BASE_URL}/auth/2fa/status`, (route) => route.fulfill({ json: { totp_enabled: true } }))
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')
  await page.locator('#security').getByRole('button', { name: 'Manage' }).click()
  await page.getByRole('button', { name: 'Disable' }).click()

  const modal = page.getByRole('dialog', { name: 'Turn off two-factor authentication' })
  await modal.getByLabel('Current password').fill(user.password)
  await modal.getByRole('button', { name: 'Continue' }).click()
  const cancel = modal.getByRole('button', { name: 'Cancel', exact: true })
  const fillsScreen = page.viewportSize()!.width < FULLSCREEN_BELOW_PX

  // Where the check fills the screen, each step's buttons sit at its bottom however short the step is. Polled,
  // since the panel eases to the new step's height
  const atScreenBottom = async (button: Locator) => {
    const [panel, box] = await Promise.all([modal.boundingBox(), button.boundingBox()])
    return Math.abs(panel!.y + panel!.height - (box!.y + box!.height)) < 40
  }
  await expect(modal.getByRole('button', { name: 'Continue' })).toHaveCount(0)
  if (fillsScreen) await expect.poll(() => atScreenBottom(cancel)).toBe(true)
  // The code step lays its footer out as the recovery step does, Turn off across the top and Back and Cancel in
  // halves under it
  await expect
    .poll(() =>
      readActionOverBackAndCancel(
        modal.getByRole('button', { name: 'Turn off', exact: true }),
        modal.getByRole('button', { name: 'Back', exact: true }),
        cancel,
      ),
    )
    .toEqual({ backLeftOfCancel: true, actionAbove: true, actionSpansRow: true, halves: true })
  await modal.getByRole('button', { name: 'Lost your authenticator?' }).click()

  const signOut = modal.getByRole('button', { name: 'Sign out to recover' })
  await expect(modal.getByRole('button', { name: 'Turn off', exact: true })).toHaveCount(0)
  if (fillsScreen) await expect.poll(() => atScreenBottom(cancel)).toBe(true)
  // The whole label shows at every size, never cut off at the button's edges. It clips at the button's padding,
  // so its drawn text is measured against the edges inside it
  await expect
    .poll(() =>
      signOut.evaluate((button) => {
        const range = document.createRange()
        range.selectNodeContents(button)
        const [text, edges, style] = [range.getBoundingClientRect(), button.getBoundingClientRect(), getComputedStyle(button)]
        const [left, right] = [
          edges.left + parseFloat(style.paddingLeft),
          edges.right - parseFloat(style.paddingRight),
        ]
        return text.width > 0 && text.left >= left - 0.5 && text.right <= right + 0.5
      }),
    )
    .toBe(true)

  // Back returns to the code step from the footer at every size, just left of Cancel and drawn as Cancel is
  const back = modal.getByRole('button', { name: 'Back', exact: true })
  await expect(back).toBeVisible()
  await expect(back).toHaveClass(/app-secondary-button/)

  // Three buttons don't fit one row, so at every size Sign out to recover takes the full width on top, and
  // Back and Cancel share the row under it in halves. Polled, since the panel eases to the new step's height
  await expect
    .poll(() => readActionOverBackAndCancel(signOut, back, cancel))
    .toEqual({ backLeftOfCancel: true, actionAbove: true, actionSpansRow: true, halves: true })

  await back.click()
  await expect(modal.getByLabel('One-time code')).toBeVisible()
})

/**
 * Reads a footer that puts its action across the top row and Back and Cancel in halves under it
 */
async function readActionOverBackAndCancel(action: Locator, back: Locator, cancel: Locator) {
  const [actionBox, backBox, cancelBox] = await Promise.all([
    action.boundingBox(),
    back.boundingBox(),
    cancel.boundingBox(),
  ])
  return {
    backLeftOfCancel: Math.abs(backBox!.y - cancelBox!.y) < 1 && backBox!.x + backBox!.width < cancelBox!.x,
    actionAbove: actionBox!.y + actionBox!.height < cancelBox!.y,
    actionSpansRow:
      Math.abs(actionBox!.x - backBox!.x) < 1 &&
      Math.abs(actionBox!.x + actionBox!.width - (cancelBox!.x + cancelBox!.width)) < 1,
    halves: Math.abs(backBox!.width - cancelBox!.width) < 1,
  }
}
