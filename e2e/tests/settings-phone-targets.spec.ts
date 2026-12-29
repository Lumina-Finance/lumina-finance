/**
 * Guards how tall a phone's buttons are in the sections of Settings. Edit, Change, Save and the rest once
 * stood 40px tall, under the 44px a finger needs
 */
import { expect, test, type Locator } from '@playwright/test'

import { asUser, createAccount, signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { stubLinkedProviders } from '../support/linkedProviders'
import { openSecurityFields } from '../support/settings'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: it sets the phone's width itself

const PHONE = { width: 390, height: 844 }
const FINGER_HEIGHT = 44
// Profile shows no button until a field is edited
const SECTIONS = [
  'security', 'delete-profile', 'runway', 'tax-advantaged-categories', 'categories', 'merchants', 'tags', 'import-rules',
]

/** Lists with a row the test adds, and that row's first button. It appears once the list has loaded */
const LISTS = ['tags', 'merchants']

/** Checks a section's drawn buttons, bank headings and rename field, not a slider's handle, a help icon or a link inside a sentence */
async function expectFingerHeight(section: Locator) {
  const targets = section.locator(
    ':is(.app-primary-button, .app-secondary-button, .app-danger-button, .app-icon-button, '
    + '.settings-bank-list [aria-expanded], .settings-field-compact .app-input):visible',
  )
  await expect(targets.first()).toBeVisible()
  const sizes = await targets.evaluateAll((all) => all.map((target) => ({
    name: target.getAttribute('aria-label') ?? target.textContent,
    height: Math.round(target.getBoundingClientRect().height),
  })))
  expect.soft(sizes.filter(({ height }) => height < FINGER_HEIGHT)).toEqual([])
}

test('draws every button of a section at least 44px tall on a phone', async ({ page, request }) => {
  await page.setViewportSize(PHONE)
  const user = await signUpUser(request)
  await createAccount(request, user, { name: 'Finger chequing' })
  const name = `Finger ${crypto.randomUUID()}`
  for (const kind of LISTS) {
    const created = await request.post(`${API_BASE_URL}/${kind}`, {
      headers: asUser(user), data: { name },
    })
    expect(created.status()).toBe(201)
  }
  await logInViaApi(page, user)

  for (const id of SECTIONS) {
    await test.step(id, async () => {
      await openPage(page, `/settings#${id}`)
      const section = page.locator(`#${id}`)
      await expect(section).toBeVisible()
      const edit = section.getByRole('button', { name: `Edit ${name}` })
      if (LISTS.includes(id)) await expect(edit).toBeVisible()
      if (id === 'runway') await expect(section.getByRole('button', { name: /^Cash/ })).toBeVisible()
      await expectFingerHeight(section)
      if (LISTS.includes(id)) {
        await edit.click()
        await expect(edit).toBeHidden()
        await expectFingerHeight(section)
      }
    })
  }

  await test.step('the open security fields', async () => {
    await openPage(page, '/settings#security')
    const security = page.locator('#security')
    await openSecurityFields(security)
    await security.getByLabel('New password', { exact: true }).fill('half-typed')
    await expect(security.getByRole('button', { name: 'Discard', exact: true })).toBeVisible()
    await expectFingerHeight(security)
  })
})

test('draws a sign-in provider\'s button at least 44px tall on a phone', async ({ page, request }) => {
  await page.setViewportSize(PHONE)
  await stubLinkedProviders(page, ['stub-provider'])
  await logInViaApi(page, await signUpUser(request))
  await openPage(page, '/settings#security')
  await expect(page.getByRole('button', { name: 'Set up a password' })).toBeVisible()
  await expectFingerHeight(page.locator('#security'))
})
