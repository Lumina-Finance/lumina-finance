import { expect, test } from '@playwright/test'
import { watchPage } from './watch.ts'

// Runs on desktop only: connecting and syncing behave the same at every size

// Bank sync in the demo reaches made-up banks, whatever token the visitor gives, and never the network

test('connects a made-up bank and syncs an account, with nothing leaving the page', async ({ page, baseURL }) => {
  const checkPage = watchPage(page)
  await page.goto('/settings#bank-connections')
  const section = page.locator('#bank-connections')
  await expect(section.getByText('SimpleFIN').filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 })

  await section.getByRole('button', { name: 'Add a connection' }).click()
  const dialogue = page.getByRole('dialog')
  await dialogue.getByLabel('Setup token').fill('any token at all')
  await dialogue.getByRole('button', { name: 'Connect' }).click()
  await expect(page.getByText(/Connected to SimpleFIN with \d+ bank accounts/)).toBeVisible()

  // Connecting opens the window that sets up every account at once. It covers the page until it closes
  const setup = page.getByRole('dialog', { name: 'Set up accounts' })
  await setup.getByRole('button', { name: 'Skip for now' }).click()
  await expect(setup).toBeHidden()

  // An account the demo's data linked to a bank last synced earlier in the day, and syncs again from its own page
  await page.getByRole('link', { name: 'Accounts', exact: true }).first().click()
  await page.getByRole('link', { name: 'Everyday Chequing' }).click()
  const synced = page.getByText(/^Synced /).filter({ visible: true }).first()
  await expect(synced).toBeVisible()
  await expect(synced).not.toHaveText('Synced just now')
  await page.getByRole('button', { name: 'Sync now' }).click()
  await expect(page.getByText('Synced just now').filter({ visible: true }).first()).toBeVisible()

  await checkPage(baseURL)
})
