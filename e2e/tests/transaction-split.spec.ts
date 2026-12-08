import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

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
import { untilBoxStill } from '../support/layout'
import { getTransactionRowButton } from '../support/selectors'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: the split's wiring is the same at every width. The layout test sets its own
// sizes, a computer's and a phone's

/**
 * Guards splitting a transaction in its edit window. Save waits until the parts add up to the amount
 * and sends nothing until then, the saved parts carry the categories and amounts chosen, the list then
 * shows the transaction with its parts under it, and a part's own window holds the amount, date and
 * account its split transaction decides. While split, the window is a folder for its parts: Category,
 * Tags, Currency, the refunds and the Refund button ease out, and the parts ease in under the date and
 * amount. These catch a split saved with parts short of the amount, parts saved with the wrong values
 * or left out of the list, a part changed or deleted apart from its split, and a field left behind,
 * snapping or not coming back on Remove split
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

test('splits a transaction into two parts once they add up, and lists the parts under it', async ({ page, request }) => {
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

  await parts.getByLabel('Part 1 amount').fill('80.00')
  await chooseFromDropdown(parts, 'Part 2 category', 'Garden supplies')
  await parts.getByLabel('Part 2 amount').fill('39.00')
  await expect(parts).toContainText('$1.00 left to split')
  let patches = 0
  page.on('request', (outgoing) => {
    if (outgoing.method() === 'PATCH' && outgoing.url().includes(`/transactions/${id}`)) patches += 1
  })
  await edit.getByTestId('transaction-submit').click()
  await expect(parts).toBeFocused()
  await expect(parts).toContainText('Please split the $1.00 left across the parts')
  // No single amount is wrong while they don't add up, so the box's message marks it and no amount does
  await expect(parts.getByLabel('Part 1 amount')).not.toHaveAttribute('aria-invalid')
  await expect(parts.getByLabel('Part 2 amount')).not.toHaveAttribute('aria-invalid')
  expect(patches).toBe(0)
  expect(await readParts(request, user, id)).toEqual([])

  // After that refused save, blanking Part 2's amount marks that amount alone
  await parts.getByLabel('Part 2 amount').fill('')
  await expect(parts).toContainText('Each part must be more than zero')
  await expect(parts.getByLabel('Part 2 amount')).toHaveAttribute('aria-invalid', 'true')
  await expect(parts.getByLabel('Part 1 amount')).not.toHaveAttribute('aria-invalid')
  expect(patches).toBe(0)

  await parts.getByLabel('Part 2 amount').fill('40.00')
  await expect(parts).toContainText('$0.00 left to split')
  await edit.getByTestId('transaction-submit').click()
  await expect(edit).toBeHidden()

  const saved = await readParts(request, user, id)
  expect(saved.map(({ category_id, amount }) => ({ category_id, amount }))).toEqual([
    { category_id: groceriesId, amount: -8000 },
    { category_id: gardenId, amount: -4000 },
  ])
  await expect(page.getByTestId(`transaction-row-${id}`)).toContainText('Split into 2')
  for (const part of saved) await expect(page.getByTestId(`transaction-row-${part.id}`)).toBeVisible()
  await expect(page.getByTestId('split-part-line')).toHaveCount(2)
})

test('makes a split transaction a folder for its parts, and brings its fields back on Remove split', async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday Chequing' })
  const id = await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -2500 })
  await logInViaApi(page, user)
  await openPage(page, '/transactions')

  const edit = await openEdit(page, id)
  await untilBoxStill(edit)
  const parts = edit.getByRole('group', { name: 'Parts' })
  const date = edit.getByRole('group', { name: 'Date', exact: true })
  const amount = edit.getByLabel('Amount', { exact: true })
  const details = edit.getByText('Details', { exact: true })
  // What a split hands to its parts, or that only the parts can take: the categorising, the currency every part
  // already shows, and the refunds. A refund links to a part from the part's own window
  const leaving = [
    edit.getByRole('combobox', { name: 'Category', exact: true }),
    edit.getByRole('combobox', { name: 'Tags', exact: true }),
    edit.getByRole('combobox', { name: 'Currency', exact: true }),
    edit.getByText('Refunds', { exact: true }),
    edit.getByTestId('transaction-refund'),
  ]
  const gapAfterDate = async () => (await amount.boundingBox())!.x - ((await date.boundingBox())!.x + (await date.boundingBox())!.width)
  // Reads where an element stands on every frame for half a second while an action runs, so a field that snaps
  // into place rather than easing shows as a jump with nothing between its two places
  const framesOf = (target: typeof amount, side: 'x' | 'y') =>
    target.evaluate(
      (element, key) =>
        new Promise<number[]>((resolve) => {
          const seen: number[] = []
          const start = performance.now()
          const read = () => {
            seen.push(Math.round(element.getBoundingClientRect()[key]))
            if (performance.now() - start < 500) requestAnimationFrame(read)
            else resolve(seen)
          }
          requestAnimationFrame(read)
        }),
      side,
    )
  const between = (frames: number[]) =>
    frames.filter((at) => at !== frames[0] && at !== frames.at(-1)).length

  await test.step('the whole window shows before the split', async () => {
    for (const field of leaving) await expect(field).toBeVisible()
    await expect(parts).toHaveCount(0)
    // Currency sits between Date and Amount, one gap from each
    expect(await gapAfterDate()).toBeGreaterThan(100)
  })

  await test.step('splitting eases the fields out and the parts in under the date and amount', async () => {
    const [amountFrames, detailsFrames] = [framesOf(amount, 'x'), framesOf(details, 'y')]
    await edit.getByTestId('split-transaction').click()
    // Amount slides over as Currency's column closes, and Details rises as Category and Tags close above it
    expect(between(await amountFrames)).toBeGreaterThanOrEqual(2)
    expect(between(await detailsFrames)).toBeGreaterThanOrEqual(2)
    for (const field of leaving) await expect(field).toHaveCount(0)
    await expect(parts).toBeVisible()
    await untilBoxStill(amount)
    expect(Math.abs((await gapAfterDate()) - 12)).toBeLessThanOrEqual(1)
    // The parts sit in Details, under the date and amount and above Notes
    expect(await parts.evaluate((box) => box.closest('section')?.querySelector('p')?.textContent)).toBe('Details')
    const partsBox = (await parts.boundingBox())!
    expect(partsBox.y).toBeGreaterThan((await amount.boundingBox())!.y)
    expect((await edit.getByLabel('Notes', { exact: true }).boundingBox())!.y).toBeGreaterThan(partsBox.y + partsBox.height)
    // Type, Account, Merchant, Date, Amount and Notes stay
    await expect(edit.getByRole('combobox', { name: 'Merchant', exact: true })).toBeVisible()
    await expect(edit.getByTestId('transaction-account')).toBeVisible()
    await expect(edit.getByLabel('Notes', { exact: true })).toBeVisible()
  })

  await test.step('Remove split eases every field back', async () => {
    const [amountFrames, detailsFrames] = [framesOf(amount, 'x'), framesOf(details, 'y')]
    await parts.getByRole('button', { name: 'Remove split' }).click()
    expect(between(await amountFrames)).toBeGreaterThanOrEqual(2)
    expect(between(await detailsFrames)).toBeGreaterThanOrEqual(2)
    for (const field of leaving) await expect(field).toBeVisible()
    await expect(parts).toHaveCount(0)
    await untilBoxStill(amount)
    expect(await gapAfterDate()).toBeGreaterThan(100)
  })
})

test("holds a part's amount, date, account and delete to its split transaction", async ({ page, request }) => {
  const { user, id, gardenPart } = await seedSplit(request)
  await logInViaApi(page, user)
  await openPage(page, '/transactions')

  const part = await openEdit(page, gardenPart.id)
  await expect(part).toContainText('Part of a split transaction')
  await expect(part.getByLabel('Amount')).toBeDisabled()
  // The date is a group of segment fields, so each segment is what the user can't change
  const dateSegments = part.getByRole('group', { name: 'Date', exact: true }).locator('input')
  await expect(dateSegments.first()).toBeVisible()
  for (const segment of await dateSegments.all()) await expect(segment).toBeDisabled()
  await expect(part.getByRole('combobox', { name: 'Account' })).toBeDisabled()
  await expect(part).toContainText("Your split transaction sets this part's amount, date and account")
  await expect(part.getByTestId('split-transaction')).toHaveCount(0)

  let deletes = 0
  page.on('request', (outgoing) => {
    if (outgoing.method() === 'DELETE' && outgoing.url().includes('/transactions/')) deletes += 1
  })
  const remove = part.getByRole('button', { name: 'Delete' })
  await expect(remove).toHaveAttribute('aria-disabled', 'true')
  // Playwright waits on a button marked unavailable, so the press is forced to try it as a user would
  await remove.click({ force: true })
  await remove.press('Enter')
  await expect(part).toBeVisible()
  expect(deletes).toBe(0)
  expect((await readParts(request, user, id)).map((saved) => saved.id)).toContain(gardenPart.id)
})

test('ticks a split transaction from its parts in selection mode, and gives a part no tick of its own', async ({
  page,
  request,
}) => {
  const { user, id, gardenPart } = await seedSplit(request)
  await logInViaApi(page, user)
  await openPage(page, '/transactions')

  await page.getByRole('button', { name: 'Select transactions', exact: true }).click()
  // The split and its parts share a title and a date, so one box under that name means the parts have none
  const ticks = page.getByRole('checkbox', { name: `Select Unknown on ${todayInTestTimezone()}`, exact: true })
  await expect(ticks).toHaveCount(1)
  await expect(ticks).not.toBeChecked()
  await expect(page.getByTestId(`transaction-row-${id}`)).toBeVisible()

  await getTransactionRowButton(page.getByTestId(`transaction-row-${gardenPart.id}`)).click()
  await expect(ticks).toBeChecked()
  // The part shows its split's selected tint, read with the pointer off both rows
  await page.mouse.move(0, 0)
  const tint = (row: string) =>
    page.getByTestId(`transaction-box-${row}`).evaluate((box) => getComputedStyle(box).backgroundColor)
  // Both rows ease their tint in, so both are read again until they agree
  await expect
    .poll(async () => {
      const [part, split] = [await tint(gardenPart.id), await tint(id)]
      return part === split && part !== 'rgba(0, 0, 0, 0)'
    })
    .toBe(true)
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

test('sets parts in from their split transaction, and lays the parts out on a phone', async ({ browser, page, request }) => {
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
  const left = async (text: string, row: string) =>
    (await page.getByTestId(`transaction-row-${row}`).getByText(text, { exact: true }).filter({ visible: true }).boundingBox())!.x

  // From 750px wide a part keeps the list's columns, so its category starts where its split's does
  await page.setViewportSize({ width: 1280, height: 800 })
  await openPage(page, '/transactions')
  expect(await left('Garden supplies', gardenPart.id)).toBeCloseTo(await left('Split into 2', id), 0)
  // Every icon sits 8px from its category and centres on that line, and a part's smaller icon starts further in
  // The box of what the icon draws. An svg's shapes sit inside its box, so they are measured, grown by half their
  // line's width, since a shape's own box runs along the middle of its line. An emoji fills its own box
  const iconBox = async (row: string) =>
    page
      .getByTestId(`transaction-row-${row}`)
      .locator('span[aria-hidden]:not([data-testid])')
      .filter({ visible: true })
      .first()
      .evaluate((icon) => {
        const shapes = Array.from(icon.querySelectorAll<SVGGraphicsElement>('svg > *')).map((shape) => {
          const svg = shape.ownerSVGElement!
          const half = (parseFloat(getComputedStyle(shape).strokeWidth) * svg.getBoundingClientRect().width) / svg.viewBox.baseVal.width / 2
          const box = shape.getBoundingClientRect()
          return { left: box.left - half, top: box.top - half, right: box.right + half, bottom: box.bottom + half }
        })
        const boxes = shapes.length > 0 ? shapes : [icon.getBoundingClientRect()]
        const [left, top] = [Math.min(...boxes.map((box) => box.left)), Math.min(...boxes.map((box) => box.top))]
        const [right, bottom] = [Math.max(...boxes.map((box) => box.right)), Math.max(...boxes.map((box) => box.bottom))]
        return { x: left, y: top, width: right - left, height: bottom - top }
      })
  const lineBox = async (text: string, row: string) =>
    (await page.getByTestId(`transaction-row-${row}`).getByText(text, { exact: true }).filter({ visible: true }).boundingBox())!
  for (const [row, text] of [
    [id, 'Split into 2'],
    [gardenPart.id, 'Garden supplies'],
  ]) {
    const [icon, line] = [await iconBox(row), await lineBox(text, row)]
    expect(Math.abs(line.x - (icon.x + icon.width) - 8)).toBeLessThanOrEqual(2)
    expect(Math.abs(icon.y + icon.height / 2 - (line.y + line.height / 2))).toBeLessThanOrEqual(2)
  }
  expect((await iconBox(gardenPart.id)).x - (await iconBox(id)).x).toBeGreaterThanOrEqual(4)
  // A plain row's icon starts level with the day heading's label and sits 8px from its first line
  const headingLabelX = () =>
    page
      .getByTestId('day-heading')
      .filter({ visible: true })
      .first()
      .evaluate((heading) => heading.getBoundingClientRect().left + parseFloat(getComputedStyle(heading).paddingLeft))
  const expectPlainIcon = async (text: string) => {
    const [icon, line] = [await iconBox(plainId), await lineBox(text, plainId)]
    expect(Math.abs(icon.x - (await headingLabelX()))).toBeLessThanOrEqual(2)
    expect(Math.abs(line.x - (icon.x + icon.width) - 8)).toBeLessThanOrEqual(2)
  }
  await expectPlainIcon('Groceries')
  // The split arrow stands as tall as an emoji, so being narrower it starts a few pixels in from the label
  const expectSplitArrowPlaced = async () => {
    const arrow = await iconBox(id)
    expect(arrow.x - (await headingLabelX())).toBeGreaterThanOrEqual(-1)
    expect(arrow.x - (await headingLabelX())).toBeLessThanOrEqual(8)
  }
  await expectSplitArrowPlaced()

  // On a phone the part's whole content sits in from its split's
  await page.setViewportSize({ width: 390, height: 844 })
  await openPage(page, '/transactions')
  expect((await left('Garden supplies', gardenPart.id)) - (await left('Split into 2', id))).toBeGreaterThanOrEqual(12)
  // There each icon sits 8px from the row's first line, the merchant, and centres on it
  for (const row of [id, gardenPart.id]) {
    const [icon, line] = [await iconBox(row), await lineBox('Unknown', row)]
    expect(Math.abs(line.x - (icon.x + icon.width) - 8)).toBeLessThanOrEqual(2)
    expect(Math.abs(icon.y + icon.height / 2 - (line.y + line.height / 2))).toBeLessThanOrEqual(2)
  }
  await expectPlainIcon('Corner Market')
  await expectSplitArrowPlaced()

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

  const edit = await openEdit(page, id)
  await untilBoxStill(edit)
  const parts = edit.getByRole('group', { name: 'Parts' })
  // A saved split opens as a folder for its parts, with the fields its parts hold already gone
  for (const name of ['Category', 'Tags', 'Currency']) {
    await expect(edit.getByRole('combobox', { name, exact: true })).toHaveCount(0)
  }
  await expect(edit.getByText('Refunds', { exact: true })).toHaveCount(0)
  await expect(edit.getByTestId('transaction-refund')).toHaveCount(0)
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
