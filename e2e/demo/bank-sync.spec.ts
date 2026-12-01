import { expect, test } from '@playwright/test'

// Bank sync in the demo reaches made-up banks, whatever token the visitor gives

test('connects a made-up bank, syncs an account, and the app works on after it', async ({ page }) => {
  await page.goto('/settings#bank-connections')
  const section = page.locator('#bank-connections')
  await expect(section.getByText('SimpleFIN').filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 })

  await section.getByRole('button', { name: 'Add a connection' }).click()
  const dialogue = page.getByRole('dialog')
  await dialogue.getByLabel('Setup token').fill('any token at all')
  await dialogue.getByRole('button', { name: 'Connect' }).click()
  await expect(page.getByText(/Connected to SimpleFIN with \d+ bank accounts/)).toBeVisible()

  // A linked account syncs from its own page
  await page.getByRole('link', { name: 'Accounts', exact: true }).first().click()
  await page.getByRole('link', { name: 'Everyday Chequing' }).click()
  await expect(page.getByText(/^Synced /).filter({ visible: true }).first()).toBeVisible()
  await page.getByRole('button', { name: 'Sync now' }).click()
  await expect(page.getByText('Synced just now').filter({ visible: true }).first()).toBeVisible()

  // The server answers as before once the sync has run
  await page.getByRole('link', { name: 'Transactions', exact: true }).first().click()
  await expect(page.getByRole('button', { name: /^Edit transaction:/ }).first()).toBeVisible()
})
