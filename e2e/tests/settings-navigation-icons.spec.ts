import { expect, test, type Locator, type Page } from '@playwright/test'

import { signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { ICON_ALIGNMENT_TOLERANCE_PX, ICON_LABEL_GAP_PX, measureIconBesideText } from '../support/iconBesideText'

// Runs on desktop only: it sets the 1280px and 390px widths it checks itself

// Every entry of the Settings navigation draws its icon 8px from its label and centred on the capitals,
// measured from the drawing since icons are drawn smaller than their boxes by an amount of their own, and
// keeps that through hover, keyboard focus and the selected look

const LONGEST_NAME = 'Tax-advantaged categories'

async function expectIconBesideLabel(entry: Locator, state: string) {
  const { gap, offCentre } = await measureIconBesideText(entry.locator('svg').first(), entry, 'before')
  const label = (await entry.innerText()).trim()
  expect(Math.abs(gap - ICON_LABEL_GAP_PX), `${label} ${state}: gap ${gap}`).toBeLessThanOrEqual(ICON_ALIGNMENT_TOLERANCE_PX)
  expect(Math.abs(offCentre), `${label} ${state}: off centre ${offCentre}`).toBeLessThanOrEqual(ICON_ALIGNMENT_TOLERANCE_PX)
}

async function expectEveryEntry(page: Page, state: string) {
  const entries = page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button')
  const count = await entries.count()
  // The list has one entry fewer where no bank provider is set up
  expect(count).toBeGreaterThanOrEqual(8)
  for (let index = 0; index < count; index += 1) await expectIconBesideLabel(entries.nth(index), state)
  await expectIconBesideLabel(page.getByRole('button', { name: 'Migrate', exact: true }), state)
  await expectIconBesideLabel(page.getByRole('button', { name: 'Export all data', exact: true }), state)
}

test('keeps each icon of the sidebar 8px from its label, at rest, hovered and focused', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')

  await test.step('at rest, the selected entry among them', async () => {
    await expectEveryEntry(page, 'at rest')
  })

  await test.step('hovered', async () => {
    const tags = page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Tags', exact: true })
    await tags.hover()
    await expectIconBesideLabel(tags, 'hovered')
  })

  await test.step('focused from the keyboard', async () => {
    const exportAll = page.getByRole('button', { name: 'Export all data', exact: true })
    await exportAll.focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(exportAll).toBeFocused()
    await expectIconBesideLabel(exportAll, 'focused')
  })
})

test('keeps each icon of the compact section menu 8px from its label, and the menu button\'s too', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')

  const menuButton = page.getByRole('button', { name: 'Profile', exact: true })
  await expectIconBesideLabel(menuButton, 'in the menu button')

  await menuButton.click()
  // The menu scales in as it opens, and its entries are measured once it has stopped
  await expect(page.locator('#settings-mobile-section-menu')).toHaveCSS('opacity', '1')
  await expectEveryEntry(page, 'in the menu')

  // The longest section name fits the menu button whole, with no ellipsis, at a 390px phone
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: LONGEST_NAME, exact: true }).click()
  await expect(page.locator('#settings-mobile-section-menu')).toHaveCount(0)
  const name = page.getByRole('button', { name: LONGEST_NAME, exact: true }).getByText(LONGEST_NAME, { exact: true })
  expect(await name.evaluate((node) => node.scrollWidth <= node.clientWidth), 'the name is cut short').toBe(true)
})
