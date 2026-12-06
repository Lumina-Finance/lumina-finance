import { expect, test } from '@playwright/test'

import { createAccount, daysFromTodayInTestTimezone, signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { linkToEmptyBankAccount, reviewBlock, waitForReviewItems } from '../support/bankSync'
import { NEEDS_BANK_SYNC } from '../support/bankSyncServer'

// Runs on desktop only: a tooltip under a resting pointer is a mouse case, and the wiring is the same at every width

// A tooltip under the pointer closes when the pointer leaves, and a pointer resting on the page sends no
// leave as a dialogue opens over it, so the tooltip would stay on the box, since tooltips are drawn above
// every dialogue. The item is opened from the keyboard, so the pointer stays where it was. The tooltip is
// read as the box first draws, since a browser may send its own leave a moment later
test('puts away the reason on a greyed Approve all as a waiting item opens for review', NEEDS_BANK_SYNC, async ({ page, request }) => {
  const user = await signUpUser(request)
  const everyday = await createAccount(request, user, { name: 'Everyday' })
  await linkToEmptyBankAccount(request, user, {
    accountId: everyday.id,
    startDate: daysFromTodayInTestTimezone(-5),
    transactions: [{ posted: daysFromTodayInTestTimezone(-1), amount: '-20.00', description: 'PARKING METER' }],
  })
  await waitForReviewItems(request, user, everyday.id, (items) => items.length === 1)
  await logInViaApi(page, user)
  await openPage(page, '/transactions')

  // No waiting item holds a merchant and a category, so the button is greyed and says why
  const approveAll = page.getByRole('button', { name: 'Approve all', exact: true })
  await expect(approveAll).toHaveAttribute('aria-disabled', 'true')
  const row = reviewBlock(page).getByRole('listitem').first().getByRole('button').first()
  await row.focus()
  await page.mouse.move(2, 2)
  await approveAll.hover()
  const reason = page.getByTestId('disabled-reason-tooltip').filter({ hasText: /\S/ })
  await expect(reason).toHaveCSS('opacity', '1')

  // The opacity the tooltip is set to, two frames after a dialogue is first in the page
  await page.evaluate(() => {
    const seen = window as unknown as { reasonWhenBoxDrew?: string }
    const watch = new MutationObserver(() => {
      if (!document.querySelector('[role="dialog"]')) return
      watch.disconnect()
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const tooltip = [...document.querySelectorAll<HTMLElement>('[data-testid="disabled-reason-tooltip"]')].find((element) =>
            element.innerText.trim(),
          )
          seen.reasonWhenBoxDrew = tooltip?.style.opacity ?? 'gone'
        }),
      )
    })
    watch.observe(document.body, { childList: true, subtree: true })
  })
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect.poll(() => page.evaluate(() => (window as unknown as { reasonWhenBoxDrew?: string }).reasonWhenBoxDrew)).toBeDefined()
  expect(await page.evaluate(() => (window as unknown as { reasonWhenBoxDrew?: string }).reasonWhenBoxDrew)).toMatch(/^(0|gone)$/)
})
