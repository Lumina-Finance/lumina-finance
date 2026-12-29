import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'

import {
  asUser,
  countLedgerTransactions,
  createAccount,
  daysFromTodayInTestTimezone,
  listLedgerTransactions,
  signUpUser,
  type TestUser,
} from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import {
  errorToast,
  linkToEmptyBankAccount,
  readReviewItems,
  reviewBlock,
  waitForReviewItems,
  type BridgeTransaction,
} from '../support/bankSync'
import { AT_EVERY_SIZE_NEEDS_BANK_SYNC, NEEDS_BANK_SYNC } from '../support/bankSyncServer'
import { ICON_ALIGNMENT_TOLERANCE_PX, measureIconBesideText } from '../support/iconBesideText'
import { expectTransactionRow, MINUS } from '../support/selectors'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only, apart from where the buttons sit and the offer's icon beside its sentence: what
// each press saved is read back through the API, the same at every size

// The rule saves its merchant and category on each waiting item as the item arrives. Approve all adds
// what is saved, or for the ticked items alone once any is ticked. After the rule changes the block
// offers Reapply updated rules, and a press saves the new values. Everyday links to an empty bank account on the fake SimpleFIN Bridge. The bridge sends four items:
// three the rule "Cafes" matches and one it doesn't

const MATCHED = 3
const UNMATCHED = 'PARKING METER'

/** The items the bank sends. The one the rule leaves is the newest, so it sits in the block's first row */
function bankItems(): BridgeTransaction[] {
  const cafes = Array.from({ length: MATCHED }, (_, index) => ({
    posted: daysFromTodayInTestTimezone(-3 - index),
    amount: `-${(5 + index).toFixed(2)}`,
    description: `CAFE ${String(index + 1).padStart(2, '0')}`,
  }))
  return [...cafes, { posted: daysFromTodayInTestTimezone(-1), amount: '-20.00', description: UNMATCHED }]
}

async function create(request: APIRequestContext, user: TestUser, path: string, data: Record<string, unknown>) {
  const response = await request.post(`${API_BASE_URL}/${path}`, { headers: asUser(user), data })
  expect(response.status()).toBe(201)
  return ((await response.json()) as { id: string }).id
}

/**
 * Signs up with Everyday linked to the bank above and the rule "Cafes", giving the merchant Corner Cafe
 * and the category Coffee shops, with its ☕ icon, to every description containing CAFE, then opens the transactions page
 * once the items the bank sends wait
 */
async function start(page: Page, request: APIRequestContext, items = bankItems()) {
  const user = await signUpUser(request)
  const everyday = await createAccount(request, user, { name: 'Everyday' })
  const merchantId = await create(request, user, 'merchants', { name: 'Corner Cafe' })
  const categoryId = await create(request, user, 'categories', { name: 'Coffee shops', kind: 'expense', icon: '☕' })
  const ruleId = await create(request, user, 'import-rules', {
    name: 'Cafes',
    match: 'all',
    tag_ids: [],
    conditions: [{ kind: 'condition', attribute: 'description', operator: 'contains', value: 'CAFE' }],
    merchant_id: merchantId,
    category_id: categoryId,
  })
  await linkToEmptyBankAccount(request, user, {
    accountId: everyday.id,
    startDate: daysFromTodayInTestTimezone(-10),
    transactions: items,
  })
  await waitForReviewItems(request, user, everyday.id, (waiting) => waiting.length === items.length)
  await logInViaApi(page, user)
  await openPage(page, '/transactions')
  return { user, accountId: everyday.id, ruleId, categoryId }
}

/**
 * Holds the answer to a request, so its press is still running while the page is measured
 *
 * @returns A function that lets the request go on
 */
async function holdRequest(page: Page, pathEnd: string): Promise<() => void> {
  let release = () => {}
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  // Held once, so the route is gone after this press with no unroute racing the held request
  await page.route(
    `**${pathEnd}`,
    async (route) => {
      await released
      await route.continue()
    },
    { times: 1 },
  )
  return release
}

/** How wide the button is before its press and while the press runs, at the pixel */
async function widthsAroundPress(page: Page, button: Locator, pathEnd: string) {
  const release = await holdRequest(page, pathEnd)
  const before = (await button.boundingBox())!.width
  await button.click()
  await expect(button).toHaveAttribute('aria-busy', 'true')
  const during = (await button.boundingBox())!.width
  release()
  return { before, during }
}

const row = (page: Page, text: string) => reviewBlock(page).getByRole('listitem').filter({ hasText: text })

// A filled row shows the rule's merchant where the bank's description would be, as the ledger shows a
// transaction, so the first cafe's row is found by its amount
const CAFE_01 = '$5.00'

/**
 * Expects a waiting row to read as a ledger row: its category in the first line, with the category's
 * icon or the stand-in one, and its merchant, or the bank's description, starting the line under it
 */
async function expectRow(page: Page, text: string, category: string, name: string) {
  const item = row(page, text)
  await expect(item.getByTestId('review-item-heading')).toHaveText(category)
  await expect(item.getByTestId('review-item-name')).toHaveText(name)
  await expect(item.getByTestId('review-item-icon')).toHaveText(category === 'Uncategorized' ? '🏷️' : '☕')
}

const OFFER = "Some items here haven't been through your current import rules."
const INTRO = 'Imported items stay out of every balance until you add them to your ledger.'

/** Gives the rule "Cafes" a new merchant, Espresso Bar, then opens the transactions page again */
async function changeRule(page: Page, request: APIRequestContext, user: TestUser, ruleId: string) {
  const merchantId = await create(request, user, 'merchants', { name: 'Espresso Bar' })
  const response = await request.patch(`${API_BASE_URL}/import-rules/${ruleId}`, {
    headers: asUser(user),
    data: { merchant_id: merchantId },
  })
  expect(response.status()).toBe(200)
  await openPage(page, '/transactions')
}

test('the rules fill items as they arrive, and Reapply updated rules and Approve all each do their own work', NEEDS_BANK_SYNC, async ({
  page,
  request,
}) => {
  const { user, accountId, ruleId, categoryId } = await start(page, request)

  await test.step('items arrive filled in by the rule, with no offer', async () => {
    await expectRow(page, CAFE_01, 'Coffee shops', 'Corner Cafe')
    await expectRow(page, UNMATCHED, 'Uncategorized', UNMATCHED)
    await expect(page.getByText(OFFER)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Approve all', exact: true })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    )
  })

  await test.step('a changed rule leaves the old values on the rows and offers Reapply updated rules', async () => {
    await changeRule(page, request, user, ruleId)

    await expect(page.getByText(OFFER)).toBeVisible()
    await expectRow(page, CAFE_01, 'Coffee shops', 'Corner Cafe')
    await expect(page.getByRole('button', { name: 'Approve all', exact: true })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    )
  })

  await test.step('Reapply updated rules saves the new values and the offer goes', async () => {
    // The button keeps its width while its press runs
    const apply = page.getByRole('button', { name: 'Reapply updated rules', exact: true })
    const widths = await widthsAroundPress(page, apply, '/bank-review/items/apply-rules')
    expect(Math.abs(widths.during - widths.before)).toBeLessThanOrEqual(0.5)

    await expect(page.getByText(`Updated ${MATCHED} waiting items with your import rules.`)).toBeVisible()
    await expectRow(page, CAFE_01, 'Coffee shops', 'Espresso Bar')
    await expect(page.getByText(OFFER)).toHaveCount(0)
    expect(await countLedgerTransactions(request, user)).toBe(0)
  })

  await test.step('Approve all adds the three filled items and leaves the one the rule does not fill', async () => {
    // The button keeps its width while its press runs
    const approve = page.getByRole('button', { name: 'Approve all', exact: true })
    const widths = await widthsAroundPress(page, approve, '/bank-review/items/approve-all')
    expect(Math.abs(widths.during - widths.before)).toBeLessThanOrEqual(0.5)

    await expect(page.getByText(`Added ${MATCHED} items to your ledger.`)).toBeVisible()
    await expect.poll(() => countLedgerTransactions(request, user)).toBe(MATCHED)

    // What was added carries the merchant and category the press saved on each item
    const ledger = await listLedgerTransactions(request, user)
    expect(ledger.map((row) => [row.merchant_name, row.category_id])).toEqual(
      Array.from({ length: MATCHED }, () => ['Espresso Bar', categoryId]),
    )
    const waiting = (await readReviewItems(request, user, accountId)).map((item) => item.bank.description)
    expect(waiting).toEqual([UNMATCHED])
    await expect(reviewBlock(page).getByRole('listitem')).toHaveCount(1)

    // Nothing left that holds both, so the button says why it is greyed
    const button = page.getByRole('button', { name: 'Approve all', exact: true })
    await expect(button).toHaveAttribute('aria-disabled', 'true')
    // The pointer has rested on the button since the press, so it leaves and comes back, as a hand would
    await page.mouse.move(2, 2)
    await button.hover()
    await expect(
      page
        .getByTestId('disabled-reason-tooltip')
        .filter({ hasText: 'No waiting item is ready to add: each needs a merchant and a category' }),
    ).toBeVisible()
  })

  await test.step('a click and Enter on the greyed button send no request', async () => {
    const button = page.getByRole('button', { name: 'Approve all', exact: true })
    const sent: string[] = []
    page.on('request', (request) => {
      if (request.url().includes('/bank-review/items/approve-all')) sent.push(request.url())
    })
    // Playwright waits for a button marked aria-disabled to come on before it clicks, so the click is forced through
    await button.click({ force: true })
    await button.focus()
    await page.keyboard.press('Enter')

    // The list read again after both presses comes after any request they would have sent
    const listAgain = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/bank-review/items'))
    await openPage(page, '/transactions')
    await listAgain
    expect(sent).toEqual([])
  })
})

test('ticking an item turns Approve all into Approve selected, which adds only the ticked items with their own values', NEEDS_BANK_SYNC, async ({
  page,
  request,
}) => {
  const { user, accountId, ruleId, categoryId } = await start(page, request)
  const tickOf = (description: string) =>
    page.getByRole('checkbox', { name: `Select ${description}, waiting for review`, exact: true })
  const approveAll = page.getByRole('button', { name: 'Approve all', exact: true })
  const approveSelected = page.getByRole('button', { name: 'Approve selected', exact: true })

  await test.step('a tick outside selection mode changes this button alone, and the row still opens its item', async () => {
    const allWidth = (await approveAll.boundingBox())!.width
    await tickOf('CAFE 01').check()
    await expect(approveSelected).toBeVisible()
    await expect(approveAll).toHaveCount(0)
    await expect.poll(async () => (await approveSelected.boundingBox())!.width).toBeGreaterThan(allWidth + 10)
    await expect(page.getByRole('button', { name: 'Export all', exact: true })).toBeVisible()

    await row(page, CAFE_01).getByRole('button', { name: /Corner Cafe/ }).click()
    const dialog = page.getByRole('dialog', { name: 'Review bank item' })
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(tickOf('CAFE 01')).toBeChecked()

    await tickOf('CAFE 01').uncheck()
    await expect(approveAll).toBeVisible()
    await expect.poll(async () => (await approveAll.boundingBox())!.width).toBeCloseTo(allWidth, 0)
  })

  await test.step('with only the unfilled item ticked it is greyed, though the others are ready', async () => {
    await tickOf(UNMATCHED).check()
    await expect(approveSelected).toHaveAttribute('aria-disabled', 'true')
    await tickOf(UNMATCHED).uncheck()
  })

  await test.step('a press the server refuses says why and keeps the ticks', async () => {
    await tickOf('CAFE 01').check()
    await tickOf('CAFE 02').check()
    // The server never refuses these items, so its refusal is canned
    const refusal = 'These items could not be added to your ledger'
    await page.route('**/bank-review/items/bulk-approve', (route) => route.fulfill({ status: 422, json: { detail: refusal } }), {
      times: 1,
    })
    await approveSelected.click()

    await expect(errorToast(page, refusal)).toBeVisible()
    await expect(tickOf('CAFE 01')).toBeChecked()
    await expect(tickOf('CAFE 02')).toBeChecked()
  })

  await test.step('the press adds the two ticked items and leaves the third, though it was ticked meanwhile', async () => {
    // Read once the width has eased to the new label, or the ease would be read as the spinner's
    await expect(approveSelected).toBeVisible()
    await approveSelected.evaluate(async (button) => {
      const running = button.getAnimations({ subtree: true })
      await Promise.all(running.map((animation) => animation.finished.catch(() => undefined)))
    })
    const release = await holdRequest(page, '/bank-review/items/bulk-approve')
    const before = (await approveSelected.boundingBox())!.width
    await approveSelected.click()
    await expect(approveSelected).toHaveAttribute('aria-busy', 'true')
    expect(Math.abs((await approveSelected.boundingBox())!.width - before)).toBeLessThanOrEqual(0.5)
    await tickOf('CAFE 03').check()
    release()

    await expect(page.getByText('Added 2 items to your ledger.', { exact: true })).toBeVisible()
    await expect(reviewBlock(page).getByRole('listitem')).toHaveCount(2)
    await expect(tickOf('CAFE 03')).toBeChecked()
    await tickOf('CAFE 03').uncheck()
    await expect(approveAll).toBeVisible()
    const ledger = await listLedgerTransactions(request, user)
    expect(ledger.map((added) => [added.amount, added.merchant_name, added.category_id])).toEqual([
      [-500, 'Corner Cafe', categoryId],
      [-600, 'Corner Cafe', categoryId],
    ])
    // The list under the block shows what was added with no reload
    await expectTransactionRow(page, ledger[0].id, `${MINUS}$5.00`)
    await expectTransactionRow(page, ledger[1].id, `${MINUS}$6.00`)
    const waiting = (await readReviewItems(request, user, accountId)).map((item) => item.bank.description)
    expect(waiting).toEqual([UNMATCHED, 'CAFE 03'])
  })

  await test.step('an item whose values changed after it was ticked is added only once it is ticked again', async () => {
    await changeRule(page, request, user, ruleId)
    await tickOf('CAFE 03').check()
    await page.getByRole('button', { name: 'Reapply updated rules', exact: true }).click()
    await expect(row(page, '$7.00').getByTestId('review-item-name')).toHaveText('Espresso Bar')
    await expect(approveSelected).toHaveAttribute('aria-disabled', 'true')
    await approveSelected.hover()
    await expect(
      page.getByTestId('disabled-reason-tooltip').filter({ hasText: '1 ticked item changed after you ticked it' }),
    ).toBeVisible()

    await tickOf('CAFE 03').uncheck()
    await tickOf('CAFE 03').check()
    await approveSelected.click()
    await expect(page.getByText('Added 1 item to your ledger.', { exact: true })).toBeVisible()
    expect((await listLedgerTransactions(request, user)).map((added) => added.merchant_name)).toEqual([
      'Corner Cafe',
      'Corner Cafe',
      'Espresso Bar',
    ])
  })
})

// The phone's narrow tint is where the offer turns into a button under its sentence, so the places are read at every size
test('ends Approve all and the tinted offer where the rows end, with Approve all across the block over the first row and Reapply updated rules as a button on a phone, and beside their sentences as links above',AT_EVERY_SIZE_NEEDS_BANK_SYNC, async ({
  page,
  request,
}) => {
  const { user, ruleId } = await start(page, request)
  await changeRule(page, request, user, ruleId)
  const sentence = page.getByText(OFFER, { exact: true })
  await expect(sentence).toBeVisible()

  // The tinted box holds the icon, the sentence and the offer
  const tintedBox = sentence.locator('..')
  const [header, approve, apply, words, tinted, icon, amount, intro, firstRow] = await Promise.all(
    [
      reviewBlock(page).getByRole('heading', { name: 'Waiting for review' }),
      page.getByRole('button', { name: 'Approve all', exact: true }),
      page.getByRole('button', { name: 'Reapply updated rules', exact: true }),
      sentence,
      tintedBox,
      tintedBox.locator('svg').first(),
      row(page, CAFE_01).getByTestId('review-item-amount'),
      page.getByText(INTRO, { exact: true }),
      reviewBlock(page).getByRole('listitem').first(),
    ].map(async (part) => (await part.boundingBox())!),
  )
  const right = (box: { x: number; width: number }) => box.x + box.width
  const bottom = (box: { y: number; height: number }) => box.y + box.height
  const INSET = 12

  // A tinted notice's icon sits 8px from its text, measured from the icon's box, and centres on its capitals
  const NOTICE_ICON_GAP = 8

  // An inline link keeps 2px either side of its label for its focus ring
  const LINK_FOCUS_ROOM = 2

  const beside = await measureIconBesideText(tintedBox.locator('svg').first(), sentence, 'before')
  expect(Math.abs(beside.offCentre)).toBeLessThanOrEqual(ICON_ALIGNMENT_TOLERANCE_PX)
  expect(Math.abs(words.x - right(icon) - NOTICE_ICON_GAP)).toBeLessThanOrEqual(0.5)

  expect(approve.y).toBeGreaterThanOrEqual(header.y + header.height)
  expect(Math.abs(right(approve) - right(amount))).toBeLessThanOrEqual(1)
  expect(Math.abs(right(tinted) - right(amount))).toBeLessThanOrEqual(1)

  expect(apply.y).toBeGreaterThanOrEqual(tinted.y)
  expect(bottom(apply)).toBeLessThanOrEqual(bottom(tinted))

  // A button a finger taps is 44px tall on a phone, and the 32px of the other buttons from 640px
  const PHONE_BUTTON_HEIGHT = 44
  const WIDE_BUTTON_HEIGHT = 32
  const buttonHeight = page.viewportSize()!.width < 640 ? PHONE_BUTTON_HEIGHT : WIDE_BUTTON_HEIGHT
  expect(approve.height).toBe(buttonHeight)
  if (page.viewportSize()!.width < 640) expect(apply.height).toBe(PHONE_BUTTON_HEIGHT)

  if (page.viewportSize()!.width < 640) {
    // Approve all closes the notices, as wide as the sentence's line, and sits just over the first row
    expect(approve.y).toBeGreaterThanOrEqual(bottom(tinted))
    expect(firstRow.y - bottom(approve)).toBeGreaterThanOrEqual(0)
    expect(firstRow.y - bottom(approve)).toBeLessThanOrEqual(12)
    expect(Math.abs(approve.x - intro.x)).toBeLessThanOrEqual(0.5)
    expect(Math.abs(approve.width - intro.width)).toBeLessThanOrEqual(1)

    // A button on its own line under the icon and the sentence, across the tint inside its padding
    expect(apply.y).toBeGreaterThanOrEqual(bottom(words))
    expect(Math.abs(apply.x - tinted.x - INSET)).toBeLessThanOrEqual(0.5)
    expect(Math.abs(right(tinted) - right(apply) - INSET)).toBeLessThanOrEqual(0.5)
  } else {
    // Approve all after its sentence, level with it
    expect(approve.x).toBeGreaterThanOrEqual(right(intro))
    expect(Math.abs(approve.y + approve.height / 2 - (intro.y + intro.height / 2))).toBeLessThanOrEqual(1)

    // After the sentence on its line, its label as far in from the tint's right edge as the icon is from its left
    expect(apply.x).toBeGreaterThanOrEqual(right(words))
    expect(Math.abs(right(tinted) - (right(apply) - LINK_FOCUS_ROOM) - INSET)).toBeLessThanOrEqual(0.5)
    expect(Math.abs(apply.y + apply.height / 2 - (words.y + words.height / 2))).toBeLessThanOrEqual(1)
  }
})

test('a refund takes its rule\'s expense category, loses it once the switch in Settings is off, and is added as money in', NEEDS_BANK_SYNC, async ({
  page,
  request,
}) => {
  const REFUND = 'CAFE REFUND'
  const refund = { posted: daysFromTodayInTestTimezone(-1), amount: '5.00', description: REFUND }
  const { user, categoryId } = await start(page, request, [refund])
  const waiting = reviewBlock(page).getByRole('listitem')
  const dialog = page.getByRole('dialog', { name: 'Review bank item' })
  const reapply = page.getByRole('button', { name: 'Reapply updated rules', exact: true })

  await test.step('the refund waits under the expense category', async () => {
    await expect(waiting.getByTestId('review-item-heading')).toHaveText('Coffee shops')
    await expect(page.getByText(OFFER)).toHaveCount(0)
  })

  await test.step('turning the switch off saves at once and offers to reapply the rules', async () => {
    await openPage(page, '/settings#import-rules')
    const toggle = page.getByRole('switch', { name: /^Set categories in either direction/ })
    await expect(toggle).toBeChecked()
    await toggle.focus()
    await page.keyboard.press('Space')
    await expect(page.getByText('Import rules setting saved.', { exact: true })).toBeVisible()
    await expect(toggle).not.toBeChecked()
    // The switch stays enabled while it saves, so a keyboard user keeps their place
    await expect(toggle).toBeFocused()

    await openPage(page, '/transactions')
    await expect(page.getByText(OFFER)).toBeVisible()
    await expect(waiting.getByTestId('review-item-heading')).toHaveText('Coffee shops')
  })

  await test.step('reapplying takes the category out, and the item says why', async () => {
    await reapply.click()
    await expect(waiting.getByTestId('review-item-heading')).toHaveText('Uncategorized')
    await waiting.getByRole('button', { name: /Corner Cafe/ }).click()
    await expect(dialog.getByText(/and "Set categories in either direction" wasn't on/)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  })

  await test.step('with the switch back on the refund is added under the category as money in', async () => {
    await openPage(page, '/settings#import-rules')
    await page.getByText('Set categories in either direction', { exact: true }).click()
    await expect(page.getByText('Import rules setting saved.', { exact: true })).toBeVisible()
    await openPage(page, '/transactions')
    await reapply.click()
    await expect(waiting.getByTestId('review-item-heading')).toHaveText('Coffee shops')
    await waiting.getByRole('button', { name: /Corner Cafe/ }).click()
    await dialog.getByRole('button', { name: 'Add to ledger', exact: true }).click()
    await expect(dialog).toBeHidden()

    const [added] = await listLedgerTransactions(request, user)
    expect([added.amount, added.category_id]).toEqual([500, categoryId])
  })
})

test('an item the rules did not match opens with a link to the rules in Settings', NEEDS_BANK_SYNC, async ({ page, request }) => {
  await start(page, request)

  await reviewBlock(page).getByRole('button', { name: UNMATCHED }).click()
  const dialog = page.getByRole('dialog', { name: 'Review bank item' })

  const link = dialog.getByRole('link', { name: /Open import rules/ })
  await expect(link).toHaveAttribute('href', '/settings#import-rules')
  await expect(link).toHaveAttribute('target', '_blank')
})
