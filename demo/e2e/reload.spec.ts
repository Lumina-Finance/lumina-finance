import { expect, test } from '@playwright/test'

// Runs on desktop only: the choice it keeps, a collapsed navigation, exists only on the desktop

test('a reload starts the demo again, keeping nothing from before it', async ({ page }) => {
  await page.goto('/settings')
  const firstName = page.getByLabel('First name')
  await expect(firstName).toHaveValue('Demo', { timeout: 60_000 })

  // A change the server saves, and a choice the app keeps in the browser's storage
  await firstName.fill('Visitor')
  await page.getByRole('button', { name: 'Save' }).first().click()
  await expect(page.getByText('Visitor').filter({ visible: true }).first()).toBeVisible()
  await page.getByRole('button', { name: 'Collapse sidebar' }).click()
  await expect(page.getByRole('button', { name: 'Keep sidebar expanded' })).toBeVisible()

  await page.reload()

  await expect(page.getByLabel('First name')).toHaveValue('Demo', { timeout: 60_000 })
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible()
})
