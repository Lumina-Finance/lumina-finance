import { expect, test } from '@playwright/test'

import { createAccount, createTransaction, signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { card } from '../support/insights'

// Runs on desktop only: the axis width is worked out from what its labels measure, and the stub below
// sets that the same way at every screen width

// Firefox on macOS measured the same cash flow label 49.017px wide on a 57px axis and 49px wide on a
// 58px axis. The axis was fitted to the rounded-up width plus 8px, so each width chose the other, the
// chart redrew without end and React replaced the page with the error screen. The stub gives Chromium
// that measurement: a label measures a fraction of a pixel wider when drawn at an odd x than at an even one
test('the cash flow and savings rate axes settle on one width when a label measures differently where it is drawn', async ({ page, request }) => {
  await page.addInitScript(() => {
    const measure = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function getBoundingClientRect(this: Element) {
      const rect = measure.call(this)
      if (!this.classList.contains('insights-y-axis-label')) return rect
      const width = Number(this.getAttribute('x')) % 2 === 1 ? 49.017 : 49
      return new DOMRect(rect.right - width, rect.y, width, rect.height)
    }
  })
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))

  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Axis width account' })
  await createTransaction(request, user, { accountId: account.id, categoryName: 'Salary', amount: 12_179 })
  await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -3_955 })
  await logInViaApi(page, user)
  await openPage(page, '/insights')

  // A 49px label takes a 57px axis, with the labels ending 8px in from its right edge. The savings rate
  // chart's plot starts 4px further in from its card's edge, and its labels with it
  for (const [index, name, labelX] of [[1, 'cash flow', '49'], [2, 'savings rate trend', '53']] as const) {
    await test.step(`the ${name} chart draws and keeps the page`, async () => {
      // The card loads once it is scrolled into view, and the crash came as its chart drew
      const chart = card(page, index)
      await chart.scrollIntoViewIfNeeded()
      const labels = chart.locator('.insights-y-axis-label')
      await expect(labels.first()).toBeVisible()

      // The axis stays at that width once the labels are drawn on it
      await expect(labels.first()).toHaveAttribute('x', labelX)
      await expect(page.getByRole('heading', { name: 'OK this was not in the plan' })).toHaveCount(0)
      expect(pageErrors).toEqual([])
    })
  }
})
