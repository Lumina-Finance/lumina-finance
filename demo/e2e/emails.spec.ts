import { expect, test } from '@playwright/test'

// Runs on desktop only: the notice, the card and the confirm page behave the same at every size

// The demo user's password, from the demo's seed
const DEMO_PASSWORD = 'password'

test('shows an email the app sends as a notice, and its link works inside the demo', async ({ page }) => {
  const newEmail = 'visitor@example.com'
  await page.goto('/settings#security')
  const card = page.locator('#security')
  await card.getByRole('button', { name: 'Edit', exact: true }).click({ timeout: 60_000 })
  await expect(card.getByLabel('Email', { exact: true })).toHaveValue('demo@example.com')

  await card.getByLabel('Email', { exact: true }).fill(newEmail)
  await card.getByRole('button', { name: 'Save', exact: true }).click()
  const dialogue = page.getByRole('dialog', { name: "Confirm it's you" })
  await dialogue.getByLabel('Current password').fill(DEMO_PASSWORD)
  await dialogue.getByRole('button', { name: 'Send email' }).click()

  const notice = page.getByRole('region', { name: `Email to ${newEmail}` })
  await expect(notice).toBeVisible()
  await expect(notice).toContainText('The demo sends no email')

  // Loading the page afresh would start a new demo, so the link has to open inside this one
  await page.evaluate(() => Object.assign(window, { sameDemo: true }))
  await notice.getByRole('link').click()
  await expect(page.getByRole('heading', { name: 'Confirm your new email' })).toBeVisible()
  await page.getByRole('button', { name: 'Confirm email' }).click()
  await expect(page.getByRole('heading', { name: 'Email changed' })).toBeVisible()
  expect(await page.evaluate(() => 'sameDemo' in window)).toBe(true)

  // The change's notice to the old address replaces the first, so notices never stack over the page
  const changed = page.getByRole('region', { name: 'Email to demo@example.com' })
  await expect(changed).toContainText('Your email was changed')
  await expect(notice).toHaveCount(0)

  await changed.getByRole('button', { name: 'Close the email' }).click()
  await expect(changed).toHaveCount(0)
})
