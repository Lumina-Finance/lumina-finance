import { expect, test } from '@playwright/test'

test('a reload starts the demo again, keeping nothing from before it', async ({ page }) => {
  await page.goto('/')
  const netWorth = page.locator('.app-card').filter({ hasText: 'Net Worth' }).first()
  await expect(netWorth).toBeVisible()
  await expect(page.locator('[aria-label^="Loading"]')).toHaveCount(0)
  const figuresBefore = await netWorth.innerText()

  // Collapsing the sidebar is kept in the browser's storage in the app itself
  await page.getByRole('button', { name: 'Collapse sidebar' }).click()
  await expect(page.getByRole('button', { name: 'Keep sidebar expanded' })).toBeVisible()

  await page.reload()

  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible()
  await expect(netWorth).toBeVisible()
  await expect(page.locator('[aria-label^="Loading"]')).toHaveCount(0)
  expect(await netWorth.innerText()).toBe(figuresBefore)
})
