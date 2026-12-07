import { expect, test, type Locator } from '@playwright/test'

import { signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { ICON_ALIGNMENT_TOLERANCE_PX, ICON_LABEL_GAP_PX, measureIconBesideText } from '../support/iconBesideText'
import { getSettingsTab } from '../support/settings'

// Runs on desktop only: only a window from 1200px wide shows the settings tabs

// Every settings tab, and Migrate and Export all data beside them, draws its icon 8px from its label and centred
// on the capitals, measured from the drawing since icons are drawn smaller than their boxes by an amount of
// their own, and keeps that through hover, keyboard focus and the selected look

async function expectIconBesideLabel(entry: Locator, state: string) {
  const { gap, offCentre } = await measureIconBesideText(entry.locator('svg').first(), entry, 'before')
  const label = (await entry.innerText()).trim()
  expect(Math.abs(gap - ICON_LABEL_GAP_PX), `${label} ${state}: gap ${gap}`).toBeLessThanOrEqual(ICON_ALIGNMENT_TOLERANCE_PX)
  expect(Math.abs(offCentre), `${label} ${state}: off centre ${offCentre}`).toBeLessThanOrEqual(ICON_ALIGNMENT_TOLERANCE_PX)
}

test('keeps each icon of the settings tabs 8px from its label, at rest, hovered and focused', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const exportAll = page.getByRole('button', { name: 'Export all data', exact: true })

  await test.step('at rest, the selected tab among them', async () => {
    await expect(getSettingsTab(page, 'Account')).toHaveAttribute('aria-current', 'page')
    for (const name of ['Account', 'Planning', 'Transactions', 'Connections']) await expectIconBesideLabel(getSettingsTab(page, name), 'at rest')
    await expectIconBesideLabel(page.getByRole('button', { name: 'Migrate', exact: true }), 'at rest')
    await expectIconBesideLabel(exportAll, 'at rest')
  })

  await test.step('hovered', async () => {
    const planning = getSettingsTab(page, 'Planning')
    await planning.hover()
    await expectIconBesideLabel(planning, 'hovered')
  })

  await test.step('focused from the keyboard', async () => {
    await exportAll.focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(exportAll).toBeFocused()
    await expectIconBesideLabel(exportAll, 'focused')
  })
})
