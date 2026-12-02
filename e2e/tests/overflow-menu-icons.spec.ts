import { expect, test } from '@playwright/test'

import { asUser, signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { ICON_ALIGNMENT_TOLERANCE_PX, ICON_LABEL_GAP_PX, measureIconBesideText } from '../support/iconBesideText'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: the menu's items are the same at every width, and only where the menu is placed changes

// The overflow menu is shared by the passkeys list and the import rules list. Each of its items draws its icon
// 8px from its label, measured from the drawing since each icon is drawn smaller than its box by an amount of its
// own: the pencil, the arrows and the trash sit at different distances from the same box gap

test('draws the icon of each overflow menu item 8px from its label, centred on the capitals', async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  const merchant = await request.post(`${API_BASE_URL}/merchants`, { headers: asUser(user), data: { name: 'Market' } })
  expect(merchant.status()).toBe(201)
  const merchantId = ((await merchant.json()) as { id: string }).id
  for (const name of ['First rule', 'Second rule']) {
    const rule = await request.post(`${API_BASE_URL}/import-rules`, {
      headers: asUser(user),
      data: {
        name,
        match: 'all',
        conditions: [{ kind: 'condition', attribute: 'description', operator: 'contains', value: name }],
        merchant_id: merchantId,
        tag_ids: [],
      },
    })
    expect(rule.status()).toBe(201)
  }

  await logInViaApi(page, user)
  await openPage(page, '/settings#import-rules')
  const section = page.locator('#import-rules')
  await expect(section.getByRole('listitem')).toHaveCount(2)

  // A menu closes on any scroll, so the page is scrolled to the button and shown there before the press
  const trigger = section.getByRole('button', { name: 'Actions for First rule', exact: true })
  await trigger.scrollIntoViewIfNeeded()
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await trigger.click()
  const menu = page.getByRole('menu', { name: 'Actions for First rule' })
  await expect(menu.getByRole('menuitem')).toHaveCount(4)

  // The menu grows out of its corner as it opens, and its items are measured once it has stopped
  await expect(menu).toHaveCSS('opacity', '1')
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))

  for (const name of ['Edit', 'Move up', 'Move down', 'Delete']) {
    const item = menu.getByRole('menuitem', { name })
    const { gap, offCentre } = await measureIconBesideText(item.locator('svg').first(), item, 'before')
    expect(Math.abs(gap - ICON_LABEL_GAP_PX), `${name}: gap ${gap}`).toBeLessThanOrEqual(ICON_ALIGNMENT_TOLERANCE_PX)
    expect(Math.abs(offCentre), `${name}: off centre ${offCentre}`).toBeLessThanOrEqual(ICON_ALIGNMENT_TOLERANCE_PX)
  }
})
