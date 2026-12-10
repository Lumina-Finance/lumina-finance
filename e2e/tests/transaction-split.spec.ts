import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'

import {
  asUser,
  createAccount,
  createCategory,
  createTransaction,
  findReferenceId,
  seedNamedRows,
  signUpUser,
  TEST_CURRENCY,
  todayInTestTimezone,
  type TestUser,
} from '../support/api'
import { chooseFromDropdown, logInViaApi, openModal, openPage } from '../support/app'
import { answerAsBankImported, BANK_SOURCE } from '../support/bankSync'
import { untilBoxStill } from '../support/layout'
import {
  fadingFrames,
  movingFrames,
  movingValues,
  probe,
  slowAnimations,
  startLayoutFrames,
  stopLayoutFrames,
  type LayoutFrame,
  type ProbeFrame,
  type ProbeTarget,
} from '../support/layoutFrames'
import { getTransactionRowButton } from '../support/selectors'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: the split's wiring is the same at every width. The layout test and the folder test
// set a phone's size themselves for what changes there

/**
 * Guards splitting a transaction in its edit window. Save waits until the parts add up to the amount
 * and sends nothing until then, the saved parts carry the categories and amounts chosen, and the list then
 * shows the parts in the transaction's place, each a row of its own that says the split's whole amount and opens the split.
 * While split, the window is a folder for its parts: Category, Tags, Currency, the refunds and the Refund
 * button ease out, and the parts ease in under the date and amount. These catch a split saved with parts
 * short of the amount, parts saved with the wrong values or left out of the list, a part opening anything
 * but its split, and a field left behind, snapping or not coming back on Remove split
 */

type SavedPart = { id: string; category_id: string; amount: number }

async function readParts(request: APIRequestContext, user: TestUser, id: string): Promise<SavedPart[]> {
  const saved = await request.get(`${API_BASE_URL}/transactions/${id}`, { headers: asUser(user) })
  expect(saved.status()).toBe(200)
  return ((await saved.json()) as { parts: SavedPart[] }).parts
}

/** Seeds a -$120.00 Groceries transaction split into $80.00 Groceries and $40.00 Garden supplies */
async function seedSplit(request: APIRequestContext) {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday Chequing' })
  const gardenId = await createCategory(request, user, { name: 'Garden supplies' })
  const [groceriesId, merchantId] = await Promise.all([
    findReferenceId(request, user, 'categories', 'Groceries'),
    findReferenceId(request, user, 'merchants', 'Unknown'),
  ])
  const created = await request.post(`${API_BASE_URL}/transactions`, {
    headers: asUser(user),
    data: {
      account_id: account.id,
      dt: todayInTestTimezone(),
      category_id: groceriesId,
      merchant_id: merchantId,
      amount: -12000,
      currency: TEST_CURRENCY,
      parts: [
        { category_id: groceriesId, merchant_id: merchantId, amount: -8000 },
        { category_id: gardenId, merchant_id: merchantId, amount: -4000 },
      ],
    },
  })
  expect(created.status(), await created.text()).toBe(201)
  const id = ((await created.json()) as { id: string }).id
  const [groceriesPart, gardenPart] = await readParts(request, user, id)
  return { user, account, id, groceriesPart, gardenPart }
}

async function openEdit(page: Page, id: string) {
  await getTransactionRowButton(page.getByTestId(`transaction-row-${id}`)).click()
  return page.getByRole('dialog', { name: 'Edit transaction', exact: true })
}

test('splits a transaction into two parts once they add up, and lists the parts in its place', async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday Chequing' })
  const gardenId = await createCategory(request, user, { name: 'Garden supplies' })
  const groceriesId = await findReferenceId(request, user, 'categories', 'Groceries')
  const id = await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -12000 })
  await logInViaApi(page, user)
  await openPage(page, '/transactions')

  const edit = await openEdit(page, id)
  await edit.getByTestId('split-transaction').click()
  // Remove split in the Parts box undoes a split, so the header's Split button rests held with its reason
  await expect(edit.getByTestId('split-transaction')).toHaveAttribute('aria-disabled', 'true')
  const parts = edit.getByRole('group', { name: 'Parts' })
  await expect(parts.getByLabel('Part 1 amount')).toHaveValue('120.00')
  // The parts start out adding up, with part 1 holding the whole amount, so nothing is red yet
  const remainderLine = parts.getByText(/left to split/)
  const isRemainderRed = () =>
    remainderLine.evaluate((line) => {
      const red = document.createElement('span')
      red.style.color = 'var(--app-negative)'
      document.body.append(red)
      const matches = getComputedStyle(line).color === getComputedStyle(red).color
      red.remove()
      return matches
    })
  await expect(parts.getByLabel('Part 1 amount')).not.toHaveAttribute('aria-invalid')
  expect(await isRemainderRed()).toBe(false)

  // Once they stop adding up, every amount and the line saying what is left turn red as the user types
  await parts.getByLabel('Part 1 amount').fill('80.00')
  await chooseFromDropdown(parts, 'Part 2 category', 'Garden supplies')
  await parts.getByLabel('Part 2 amount').fill('39.00')
  await expect(parts).toContainText('$1.00 left to split')
  await expect(parts.getByLabel('Part 1 amount')).toHaveAttribute('aria-invalid', 'true')
  await expect(parts.getByLabel('Part 2 amount')).toHaveAttribute('aria-invalid', 'true')
  await expect(parts.getByLabel('Part 1 amount')).toHaveClass(/app-input-error/)
  expect(await isRemainderRed()).toBe(true)
  let patches = 0
  page.on('request', (outgoing) => {
    if (outgoing.method() === 'PATCH' && outgoing.url().includes(`/transactions/${id}`)) patches += 1
  })
  await edit.getByTestId('transaction-submit').click()
  await expect(parts).toBeFocused()
  await expect(parts).toContainText('Please split the $1.00 left across the parts')
  await expect(parts.getByLabel('Part 1 amount')).toHaveAttribute('aria-invalid', 'true')
  await expect(parts.getByLabel('Part 2 amount')).toHaveAttribute('aria-invalid', 'true')
  expect(patches).toBe(0)
  expect(await readParts(request, user, id)).toEqual([])

  // After that refused save, a blank Part 2 still leaves the parts short, so both amounts stay red
  await parts.getByLabel('Part 2 amount').fill('')
  await expect(parts).toContainText('Each part must be more than zero')
  await expect(parts.getByLabel('Part 2 amount')).toHaveAttribute('aria-invalid', 'true')
  await expect(parts.getByLabel('Part 1 amount')).toHaveAttribute('aria-invalid', 'true')
  expect(patches).toBe(0)

  // Adding up again clears the red
  await parts.getByLabel('Part 2 amount').fill('40.00')
  await expect(parts).toContainText('$0.00 left to split')
  await expect(parts.getByLabel('Part 1 amount')).not.toHaveAttribute('aria-invalid')
  await expect(parts.getByLabel('Part 2 amount')).not.toHaveAttribute('aria-invalid')
  expect(await isRemainderRed()).toBe(false)
  await edit.getByTestId('transaction-submit').click()
  await expect(edit).toBeHidden()

  const saved = await readParts(request, user, id)
  expect(saved.map(({ category_id, amount }) => ({ category_id, amount }))).toEqual([
    { category_id: groceriesId, amount: -8000 },
    { category_id: gardenId, amount: -4000 },
  ])
  // The parts take the split's place in the list, each a full row with its category, account, amount and the split's whole amount
  await expect(page.getByTestId(`transaction-row-${id}`)).toHaveCount(0)
  for (const [part, name, amount] of [
    [saved[0], 'Groceries', '$80.00'],
    [saved[1], 'Garden supplies', '$40.00'],
  ] as const) {
    const row = page.getByTestId(`transaction-row-${part.id}`)
    await expect(row).toContainText(name)
    await expect(row).toContainText('Everyday Chequing')
    await expect(row.getByTestId('transaction-amount').filter({ visible: true })).toContainText(amount)
    await expect(row.getByTestId('split-part-total').filter({ visible: true })).toHaveText(/^of .*\$120\.00$/)
  }
})

test('makes a split transaction a folder for its parts, and brings its fields back on Remove split', async ({
  page,
  request,
}) => {
  // GitHub's machines draw too few frames a second to see a fade of a fifth of a second, so every animation here
  // runs four times slower
  await slowAnimations(page, 4)
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday Chequing' })
  const id = await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -2500 })
  // Money coming in that could refund it, so the Refunds section offers its link
  await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: 1500 })
  await logInViaApi(page, user)
  await openPage(page, '/transactions')

  const edit = await openEdit(page, id)
  await untilBoxStill(edit)
  const parts = edit.getByRole('group', { name: 'Parts' })
  const date = edit.getByRole('group', { name: 'Date', exact: true })
  const amount = edit.getByLabel('Amount', { exact: true })
  const notes = edit.getByLabel('Notes', { exact: true })
  const category = edit.getByRole('combobox', { name: 'Category', exact: true })
  const currency = edit.getByRole('combobox', { name: 'Currency', exact: true })
  const split = edit.getByRole('button', { name: 'Split transaction', exact: true })
  const refund = edit.getByRole('button', { name: 'Refund', exact: true })
  const linkRefund = edit.getByRole('button', { name: 'Link an existing refund', exact: true })
  const removeSplit = parts.getByRole('button', { name: 'Remove split' })
  // What a split hands to its parts, or that only the parts can take: the categorising, the currency every part
  // already shows, and the refunds. A refund links to a part from the part's own window. The refunds are found
  // by their one control
  const leaving = {
    category,
    tags: edit.getByRole('combobox', { name: 'Tags', exact: true }),
    currency,
    refunds: linkRefund,
    refund,
  }
  // The same fields found afresh as they come back, since each returns as a new element
  const inWindow = (selector: string) => `[role="dialog"] ${selector}`
  const returning: Record<keyof typeof leaving, ProbeTarget> = {
    category: inWindow('[id^="txn-category"]'),
    tags: inWindow('[id^="txn-tags"]'),
    currency: inWindow('[id^="txn-currency"]'),
    refunds: { selector: inWindow('button'), text: 'Link an existing refund' },
    refund: inWindow('button[aria-label="Refund"]'),
  }
  const gap = async (before: Locator, after: Locator) => {
    const [first, second] = [(await before.boundingBox())!, (await after.boundingBox())!]
    return second.x - (first.x + first.width)
  }
  // The fields that stay are marked once, and each that leaves is marked before it goes, so the recorder still
  // finds it while it fades
  const markStaying = async () => ({
    amount: await probe(amount, 'amount'),
    date: await probe(date, 'date'),
    notes: await probe(notes, 'notes'),
    split: await probe(split, 'split'),
  })
  let staying = await markStaying()
  const markLeaving = async () => {
    const marked: Record<string, string> = {}
    for (const [name, field] of Object.entries(leaving)) marked[name] = await probe(field, name)
    return marked
  }
  // Records from just before the press until Amount stands still and whatever leaves has gone, so a slow
  // machine that answers the press late still has the whole move recorded
  const record = async (
    press: Locator,
    probes: Record<string, ProbeTarget>,
    gone: Locator[],
  ) => {
    await startLayoutFrames(page, { ...staying, ...probes })
    await press.click()
    await untilBoxStill(amount)
    for (const field of gone) await expect(field).toHaveCount(0)
    return stopLayoutFrames(page)
  }
  // Every element that leaves or arrives fades over frames a viewer sees
  const expectFades = (frames: LayoutFrame[], names: string[], how: string) => {
    for (const name of names) expect.soft(fadingFrames(frames, name).length, `${name} ${how}`).toBeGreaterThanOrEqual(2)
  }
  // Currency stays inside its own column while the column eases open or closed, so it never shows under Amount.
  // Beside Amount it fades whole, never cut short to a line under its label, and only while its column stands
  // open, so a half-closed column never cuts it beside Amount. Amount stands in the same row, so anything the
  // window's scrolling body cuts from one it cuts from both
  const expectCurrencyInItsColumn = (frames: LayoutFrame[]) => {
    const shown = (field: ProbeFrame) => (field.visibleBottom - field.y) / field.height
    const whole = Math.max(0, ...frames.flatMap(({ probes }) => (probes.currency ? [probes.currency.width] : [])))
    const wrong = frames.flatMap(({ probes: { currency: seen, amount: beside } }) => {
      if (!seen || !beside || seen.opacity <= 0.02) return []
      const found: string[] = []
      if (seen.visibleRight > beside.x + 1) {
        found.push(`drawn to ${seen.visibleRight.toFixed(1)} with Amount at ${beside.x.toFixed(1)}`)
      }
      if (shown(seen) < shown(beside) - 0.05) found.push(`${(shown(seen) * 100).toFixed(0)}% of its height drawn`)
      if (seen.opacity > 0.05 && seen.visibleRight - seen.x < whole - 2) {
        const drawn = seen.visibleRight - seen.x
        found.push(`${drawn.toFixed(1)}px of ${whole}px drawn at ${seen.opacity.toFixed(2)}`)
      }
      return found
    })
    expect.soft(wrong, 'frames with Currency drawn past Amount, cut short or cut by its column').toEqual([])
  }
  // Refund's round button is gone from view before its box cuts it, so a viewer never sees it sliced flat
  const expectRefundWhole = (frames: LayoutFrame[]) => {
    const seen = frames.flatMap(({ probes }) => (probes.refund ? [probes.refund] : []))
    const whole = Math.max(...seen.map((button) => button.width))
    const sliced = seen.filter((button) => button.opacity > 0.05 && button.visibleRight - button.x < whole - 2)
    expect.soft(
      sliced.map((button) => `${(button.visibleRight - button.x).toFixed(1)}px of ${whole}px at ${button.opacity.toFixed(2)}`),
      'frames with Refund drawn sliced',
    ).toEqual([])
  }
  // How far Split moves from one frame to the next, from the frame given. Without both frames, as when Refund
  // came or went unseen between two frames, the move counts as endless
  const splitStep = (frames: LayoutFrame[], from: number) => {
    const [before, after] = [frames[from]?.probes.split, frames[from + 1]?.probes.split]
    return from >= 0 && before && after ? Math.abs(after.x - before.x) : Number.POSITIVE_INFINITY
  }
  let currencyGap = 0

  await test.step('the whole window shows before the split', async () => {
    for (const field of Object.values(leaving)) await expect(field).toBeVisible()
    await expect(parts).toHaveCount(0)
    currencyGap = await gap(date, currency)
    expect(await gap(date, amount)).toBeGreaterThan((await currency.boundingBox())!.width)
  })

  await test.step('splitting eases the fields out and the parts in under the date and amount', async () => {
    const frames = await record(
      split,
      { ...(await markLeaving()), parts: inWindow('[role="group"][aria-label="Parts"]') },
      Object.values(leaving),
    )
    expectFades(frames, Object.keys(leaving), 'fades out')
    expectFades(frames, ['parts'], 'fades in')
    expectCurrencyInItsColumn(frames)
    expectRefundWhole(frames)
    // Amount slides over as Currency's column closes, Date rises as Category and Tags close above it, and Notes
    // moves as the parts open above it
    expect.soft(movingFrames(frames, 'amount', 'x').length, 'Amount slides over').toBeGreaterThanOrEqual(2)
    expect.soft(movingFrames(frames, 'date', 'y').length, 'Date rises').toBeGreaterThanOrEqual(2)
    expect.soft(movingFrames(frames, 'notes', 'y').length, 'Notes moves').toBeGreaterThanOrEqual(2)
    // Split slides over as Refund narrows, and stays put once Refund has gone
    const lastWithRefund = frames.findLastIndex((frame) => frame.probes.refund !== null)
    expect.soft(splitStep(frames, lastWithRefund), 'px Split moves as Refund leaves the page').toBeLessThanOrEqual(3)

    await expect(parts).toBeVisible()
    // Date and Amount close up to the gap Date kept before Currency
    expect(Math.abs((await gap(date, amount)) - currencyGap)).toBeLessThanOrEqual(1)
    // The parts sit in Details, under the date and amount and above Notes
    expect(await parts.evaluate((box) => box.closest('section')?.querySelector('p')?.textContent)).toBe('Details')
    const partsBox = (await parts.boundingBox())!
    expect(partsBox.y).toBeGreaterThan((await amount.boundingBox())!.y)
    expect((await notes.boundingBox())!.y).toBeGreaterThan(partsBox.y + partsBox.height)
    // Type, Account, Merchant, Date, Amount and Notes stay
    await expect(edit.getByRole('combobox', { name: 'Merchant', exact: true })).toBeVisible()
    await expect(edit.getByRole('combobox', { name: 'Account', exact: true })).toBeVisible()
    await expect(notes).toBeVisible()
  })

  await test.step('Remove split eases every field back with its value', async () => {
    const frames = await record(removeSplit, { parts: await probe(parts, 'parts'), ...returning }, [parts])
    expectFades(frames, ['parts'], 'fades out')
    expectFades(frames, Object.keys(returning), 'fades back in')
    expectCurrencyInItsColumn(frames)
    expectRefundWhole(frames)
    expect.soft(movingFrames(frames, 'amount', 'x').length, 'Amount slides back').toBeGreaterThanOrEqual(2)
    expect.soft(movingFrames(frames, 'date', 'y').length, 'Date drops back').toBeGreaterThanOrEqual(2)
    expect.soft(movingFrames(frames, 'notes', 'y').length, 'Notes moves back').toBeGreaterThanOrEqual(2)
    // The recording starts before the press, so it sees Split on the frame before Refund returns. Split slides
    // back from there as Refund widens
    const firstWithRefund = frames.findIndex((frame) => frame.probes.refund !== null)
    expect.soft(splitStep(frames, firstWithRefund - 1), 'px Split moves as Refund returns to the page').toBeLessThanOrEqual(3)
    for (const field of Object.values(leaving)) await expect(field).toBeVisible()
    await expect(category).toContainText('Groceries')
    expect(Math.abs((await gap(date, currency)) - currencyGap)).toBeLessThanOrEqual(1)
  })

  await test.step('a refund link picked but not saved holds Split', async () => {
    await linkRefund.click()
    const picker = page.getByRole('dialog', { name: 'Link a refund', exact: true })
    await picker.getByTestId('link-candidate').getByRole('button').click()
    await picker.getByRole('button', { name: 'Link', exact: true }).click()
    const unlink = edit.getByRole('button', { name: /^Unlink/ })
    await expect(unlink).toHaveCount(1)
    // A split transaction can't hold a link, so folding the unsaved link out of sight would make Save fail
    await expect(split).toHaveAttribute('aria-disabled', 'true')
    await expect(split).toHaveAccessibleDescription('Please save or remove the unsaved links before splitting this transaction')
    // Playwright waits on a button marked unavailable, so the press is forced to try it as a user would
    await split.click({ force: true })
    await expect(parts).toHaveCount(0)
    await unlink.click()
    await expect(unlink).toHaveCount(0)
    await expect(split).not.toHaveAttribute('aria-disabled', 'true')
  })

  await test.step('Refund works again, and a refund added but not saved holds Split', async () => {
    await refund.click()
    const added = page.getByRole('dialog', { name: 'Add refund', exact: true })
    await added.getByLabel('Amount', { exact: true }).fill('10.00')
    await added.getByRole('button', { name: 'Add refund', exact: true }).click()
    await expect(edit.getByRole('button', { name: /^Unlink/ })).toHaveCount(1)
    await expect(split).toHaveAttribute('aria-disabled', 'true')
    await expect(split).toHaveAccessibleDescription('Please save or remove the unsaved links before splitting this transaction')
    await split.click({ force: true })
    await expect(parts).toHaveCount(0)
  })

  await test.step('under reduced motion every field goes and comes back in one frame', async () => {
    // A field reads the setting as it appears, so the window opens again under it. Cancel drops the held refund
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await edit.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(edit).toBeHidden()
    await openEdit(page, id)
    await untilBoxStill(edit)
    staying = await markStaying()
    const expectInstant = (frames: LayoutFrame[], names: string[]) => {
      for (const name of names) expect(fadingFrames(frames, name), `${name} fades`).toEqual([])
      expect(movingFrames(frames, 'amount', 'x'), 'Amount slides').toEqual([])
      expect(movingFrames(frames, 'date', 'y'), 'Date moves').toEqual([])
    }
    const splitProbes = await markLeaving()
    expectInstant(await record(split, splitProbes, Object.values(leaving)), Object.keys(splitProbes))
    expectInstant(
      await record(removeSplit, { parts: await probe(parts, 'parts'), ...returning }, [parts]),
      ['parts', ...Object.keys(returning)],
    )
  })

  await test.step('on a phone Currency closes upwards and opens downwards, with Amount moving with it', async () => {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await edit.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(edit).toBeHidden()
    await page.setViewportSize({ width: 390, height: 844 })
    await openEdit(page, id)
    await untilBoxStill(edit)
    staying = await markStaying()
    // Date sits above Currency and Amount under it, and the fields that leave above Details move both, so the
    // room between Date and Amount is Currency's own height
    const expectEased = (frames: LayoutFrame[], how: string) => {
      expect.soft(fadingFrames(frames, 'currency').length, `Currency ${how} on a phone`).toBeGreaterThanOrEqual(2)
      const room = frames.flatMap(({ probes: { date: above, amount: below } }) =>
        above && below ? [below.y - above.y] : [],
      )
      expect.soft(movingValues(room).length, `Amount moves as Currency ${how} on a phone`).toBeGreaterThanOrEqual(2)
    }
    expectEased(await record(split, { currency: await probe(currency, 'currency') }, [currency]), 'closes')
    expectEased(await record(removeSplit, { currency: returning.currency }, [parts]), 'opens')
  })
})

test('opens the split transaction from either of its parts', async ({ page, request }) => {
  const { user, groceriesPart, gardenPart } = await seedSplit(request)
  await logInViaApi(page, user)
  await openPage(page, '/transactions')

  for (const part of [groceriesPart, gardenPart]) {
    const edit = await openEdit(page, part.id)
    // The split's own window, a folder for both parts, never the part's own
    const parts = edit.getByRole('group', { name: 'Parts' })
    await expect(parts.getByLabel('Part 1 amount')).toHaveValue('80.00')
    await expect(parts.getByLabel('Part 2 amount')).toHaveValue('40.00')
    await expect(edit.getByLabel('Amount', { exact: true })).toHaveValue('120.00')
    await expect(edit).not.toContainText('Part of a split transaction')
    await edit.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(edit).toBeHidden()
  }
})

test("shows a bank-imported split's bank marker on each of its parts", async ({ page, request }) => {
  const { user, id, groceriesPart, gardenPart } = await seedSplit(request)
  // The server ties the split, not its parts, to the bank
  await answerAsBankImported(page, { [id]: BANK_SOURCE })
  await logInViaApi(page, user)
  await openPage(page, '/transactions')

  for (const part of [groceriesPart, gardenPart]) {
    const row = page.getByTestId(`transaction-row-${part.id}`)
    await expect(row.getByRole('button', { name: 'From SimpleFIN', exact: true }).filter({ visible: true })).toBeVisible()
  }
})

test('ticks every part of a split transaction together in selection mode', async ({ page, request }) => {
  const { user, groceriesPart, gardenPart } = await seedSplit(request)
  await logInViaApi(page, user)
  await openPage(page, '/transactions')

  await page.getByRole('button', { name: 'Select transactions', exact: true }).click()
  // Each part is a row with its own box, and both stand for the one split transaction
  const ticks = page.getByRole('checkbox', { name: `Select Unknown on ${todayInTestTimezone()}`, exact: true })
  await expect(ticks).toHaveCount(2)
  await expect(ticks.first()).not.toBeChecked()

  await getTransactionRowButton(page.getByTestId(`transaction-row-${gardenPart.id}`)).click()
  await expect(ticks.nth(0)).toBeChecked()
  await expect(ticks.nth(1)).toBeChecked()
  await expect(page.getByTestId(`transaction-row-${groceriesPart.id}`)).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Edit transaction', exact: true })).toHaveCount(0)
})

// A saved transaction's type can't change, so only a new one can be split and then made a transfer
test('takes the parts away when a new split transaction becomes a transfer', async ({ page, request }) => {
  const user = await signUpUser(request)
  await createAccount(request, user, { name: 'Everyday Chequing' })
  await createAccount(request, user, { name: 'Savings' })
  await logInViaApi(page, user)
  await openPage(page, '/transactions')

  const add = await openModal(page, ['Add transaction'], 'Add transaction')
  await add.getByTestId('split-transaction').click()
  await expect(add.getByRole('group', { name: 'Parts' })).toBeVisible()
  await add.getByRole('tab', { name: 'Transfer', exact: true }).click()
  await expect(add.getByRole('group', { name: 'Parts' })).toHaveCount(0)
  await expect(add.getByTestId('split-transaction')).toHaveAttribute('aria-disabled', 'true')
})

test("lays a part out as a plain row with the split's whole amount under its own, and lays out the split's window on a phone", async ({
  browser,
  page,
  request,
}) => {
  const { user, account, id, gardenPart } = await seedSplit(request)
  // A merchant of the user's own with no default category, so its transaction's window offers to make one
  await seedNamedRows(request, user, 'merchants', ['Corner Market'])
  const plainId = await createTransaction(request, user, {
    accountId: account.id,
    categoryName: 'Groceries',
    merchantName: 'Corner Market',
    amount: -2500,
  })
  await logInViaApi(page, user)
  const row = (rowId: string) => page.getByTestId(`transaction-row-${rowId}`)
  // The category icon's own box
  const iconBox = async (rowId: string) =>
    (await row(rowId).locator('span[aria-hidden]:not([data-testid])').filter({ visible: true }).first().boundingBox())!
  const lineBox = async (text: string, rowId: string) =>
    (await row(rowId).getByText(text, { exact: true }).filter({ visible: true }).boundingBox())!
  const headingLabelX = () =>
    page
      .getByTestId('day-heading')
      .filter({ visible: true })
      .first()
      .evaluate((heading) => heading.getBoundingClientRect().left + parseFloat(getComputedStyle(heading).paddingLeft))
  // A part's icon stands where a plain row's does: level with the day heading's label and 8px from its first line
  const expectPlaced = async (rowId: string, firstLine: string) => {
    const [icon, line] = [await iconBox(rowId), await lineBox(firstLine, rowId)]
    expect(Math.abs(icon.x - (await headingLabelX()))).toBeLessThanOrEqual(2)
    expect(Math.abs(line.x - (icon.x + icon.width) - 8)).toBeLessThanOrEqual(2)
  }
  // The split's whole amount sits under the part's amount, its right edge on the amount's, and a plain row has none
  const expectTotalled = async () => {
    const amount = (await row(gardenPart.id).getByTestId('transaction-amount').filter({ visible: true }).boundingBox())!
    const total = row(gardenPart.id).getByTestId('split-part-total').filter({ visible: true })
    await expect(total).toHaveText(/^of .*\$120\.00$/)
    const box = (await total.boundingBox())!
    expect(Math.abs(box.x + box.width - (amount.x + amount.width))).toBeLessThanOrEqual(1)
    expect(box.y).toBeGreaterThanOrEqual(amount.y + 14)
    await expect(row(plainId).getByTestId('split-part-total')).toHaveCount(0)
  }

  await page.setViewportSize({ width: 1280, height: 800 })
  await openPage(page, '/transactions')
  await expect(row(id)).toHaveCount(0)
  await expectPlaced(plainId, 'Groceries')
  await expectPlaced(gardenPart.id, 'Garden supplies')
  await expectTotalled()

  await page.setViewportSize({ width: 390, height: 844 })
  await openPage(page, '/transactions')
  await expectPlaced(plainId, 'Corner Market')
  await expectPlaced(gardenPart.id, 'Unknown')
  await expectTotalled()

  // On a touch phone the header's Split and Refund buttons show their labels, with no pointer to rest on them.
  // They take their own line under the title, each a 44px tall tap, so their labels never squeeze the title onto
  // a second line
  const touch = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const phone = await touch.newPage()
  await logInViaApi(phone, user)
  await openPage(phone, '/transactions')
  const plain = await openEdit(phone, plainId)
  // The dialogue grows into place as it opens, so every box is read once it stands still
  await untilBoxStill(plain)
  const heading = plain.getByRole('heading', { name: 'Edit transaction' })
  const title = (await heading.boundingBox())!
  const titleLineHeight = await heading.evaluate((element) => parseFloat(getComputedStyle(element).lineHeight))
  expect(title.height).toBeLessThanOrEqual(titleLineHeight + 1)
  for (const [testId, label] of [
    ['split-transaction', 'Split'],
    ['transaction-refund', 'Refund'],
  ] as const) {
    const button = plain.getByTestId(testId)
    await expect(button.getByText(label, { exact: true })).toBeVisible()
    const area = (await button.boundingBox())!
    // The label is open in full, so the button is wider than its 46px icon alone
    expect(area.width).toBeGreaterThan(60)
    expect(area.y).toBeGreaterThanOrEqual(title.y + title.height)
    expect(area.height).toBeGreaterThanOrEqual(44)
  }
  await touch.close()

  // A saved split opens as a folder for its parts, already folded on the window's first frame. The recorder
  // starts before the window does, so it sees that frame. The window scales and fades in as a whole, so Notes
  // is placed by its laid-out top and the parts are measured against Amount's opacity
  await startLayoutFrames(page, {
    amount: '[role="dialog"] [id^="txn-amount"]',
    notes: '[role="dialog"] [id^="txn-notes"]',
    parts: '[role="dialog"] [role="group"][aria-label="Parts"]',
    category: '[role="dialog"] [id^="txn-category"]',
    tags: '[role="dialog"] [id^="txn-tags"]',
    currency: '[role="dialog"] [id^="txn-currency"]',
    refunds: { selector: '[role="dialog"] button', text: 'Link an existing refund' },
    refund: '[role="dialog"] button[aria-label="Refund"]',
  })
  const edit = await openEdit(page, gardenPart.id)
  await untilBoxStill(edit)
  const opening = (await stopLayoutFrames(page)).filter((frame) => frame.probes.amount !== null)
  expect(opening.length, 'frames with the window open').toBeGreaterThanOrEqual(2)
  const notesTop = opening.at(-1)!.probes.notes!.layoutTop
  for (const { probes } of opening) {
    expect(probes.notes?.layoutTop, 'Notes stands where it settles').toBe(notesTop)
    expect(probes.parts!.opacity, 'the parts are as drawn as Amount').toBeCloseTo(probes.amount!.opacity, 2)
    const gone = [probes.category, probes.tags, probes.currency, probes.refunds, probes.refund]
    expect(gone, 'Category, Tags, Currency, the refunds and Refund are gone').toEqual([null, null, null, null, null])
  }
  const parts = edit.getByRole('group', { name: 'Parts' })
  const box = async (label: string) => (await parts.getByLabel(label, { exact: true }).boundingBox())!
  const [category1, amount1, category2] = [await box('Part 1 category'), await box('Part 1 amount'), await box('Part 2 category')]
  // Parts sit further apart than a part's own category and amount lines
  expect(category2.y - (amount1.y + amount1.height)).toBeGreaterThan(amount1.y - (category1.y + category1.height))
  // Add part and Remove split take the two edges of the fields above them
  const addPart = (await parts.getByRole('button', { name: 'Add part' }).boundingBox())!
  const removeSplit = (await parts.getByRole('button', { name: 'Remove split' }).boundingBox())!
  // Add part's box starts at its plus sign's box, whose drawn stroke sits a few pixels in from it
  expect(Math.abs(addPart.x - category1.x)).toBeLessThanOrEqual(4)
  expect(Math.abs(removeSplit.x + removeSplit.width - (category1.x + category1.width))).toBeLessThanOrEqual(3)
  // Add part's plus is drawn 8px from its label, and the underline starts under the label's first letter
  const addPartGap = await parts.getByRole('button', { name: 'Add part' }).evaluate((button) => {
    const svg = button.querySelector('svg')!
    const half = (parseFloat(getComputedStyle(svg).strokeWidth) * svg.getBoundingClientRect().width) / svg.viewBox.baseVal.width / 2
    const plusRight = Math.max(...Array.from(svg.querySelectorAll<SVGGraphicsElement>('svg > *')).map((shape) => shape.getBoundingClientRect().right)) + half
    const label = Array.from(button.querySelectorAll('*'))
      .flatMap((element) => Array.from(element.childNodes))
      .find((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.includes('Add part'))!
    const range = document.createRange()
    range.selectNodeContents(label)
    const labelLeft = range.getBoundingClientRect().left
    const underlineStart = parseFloat(getComputedStyle(button).getPropertyValue('--link-underline-start'))
    return { drawn: labelLeft - plusRight, underline: labelLeft - button.getBoundingClientRect().left - underlineStart }
  })
  expect(Math.abs(addPartGap.drawn - 8)).toBeLessThanOrEqual(1)
  expect(Math.abs(addPartGap.underline)).toBeLessThanOrEqual(1)

  // Every split control takes a 44px tall tap on a phone: a tap 21px above or below a link's middle lands on it
  for (const name of ['Add part', 'Remove split']) {
    // Held in the body's middle first, so the dialogue's footer covers no part of the tap
    await parts.getByRole('button', { name }).evaluate((element) => element.scrollIntoView({ block: 'center' }))
    await untilBoxStill(parts.getByRole('button', { name }))
    const link = (await parts.getByRole('button', { name }).boundingBox())!
    for (const offset of [-21, 21]) {
      expect(await buttonNameAt(page, link.x + link.width / 2, link.y + link.height / 2 + offset)).toBe(name)
    }
  }
  const remove = (await parts.getByRole('button', { name: 'Remove part 1' }).boundingBox())!
  expect(remove.height).toBeGreaterThanOrEqual(44)
  expect(remove.width).toBeGreaterThanOrEqual(44)
})

/** The text of the button a tap at the given point lands on, or null when it lands on none */
async function buttonNameAt(page: Page, x: number, y: number): Promise<string | null> {
  return page.evaluate(
    ([px, py]) => document.elementFromPoint(px, py)?.closest('button')?.textContent?.trim() ?? null,
    [x, y],
  )
}
