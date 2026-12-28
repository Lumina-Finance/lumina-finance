import { expect, test, type Locator, type Page } from '@playwright/test'

import { createAccount, signUpUser } from '../support/api'
import { logInViaApi, openModal, openPage, readSettledBox } from '../support/app'
import { openFilters, selectFacet } from '../support/filters'

// An error sits opposite its field's label while it fits there on one line. One that doesn't goes under the
// field, so the label row stays one line and the field stays level with the one beside it. A date's error is
// always under it, so two dates side by side say theirs in the same place. Each test sets the widths it needs,
// so it runs on desktop alone

const DESKTOP = { width: 1280, height: 800 }
const PHONE = { width: 390, height: 844 }

// One line of an error is 20px tall
const ONE_LINE_PX = 21

async function fillDate(scope: Locator, name: string, [year, month, day]: [string, string, string]) {
  const group = scope.getByRole('group', { name, exact: true })
  await group.getByRole('textbox', { name: 'Year', exact: true }).fill(year)
  await group.getByRole('textbox', { name: 'Month', exact: true }).fill(month)
  await group.getByRole('textbox', { name: 'Day', exact: true }).fill(day)
  return group
}

/** The error a field points to as its description. The id follows the error wherever it is drawn */
async function errorOf(page: Page, control: Locator) {
  await expect(control).toHaveAttribute('aria-invalid', 'true')
  return page.locator(`[id="${await control.getAttribute('aria-describedby')}"]`)
}

/**
 * Waits for the error to be drawn in one place only. It is aligned left under its field and right beside its
 * label. A count of one alone would pass just after a resize, before the error has started to move, and it is
 * then drawn in both places until it has left the old one
 */
async function expectDrawnOnce(error: Locator, textAlign: 'left' | 'right') {
  const alignments = () => error.evaluateAll((copies) => copies.map((copy) => getComputedStyle(copy).textAlign))
  await expect.poll(alignments).toEqual([textAlign])
}

async function expectUnderField(error: Locator, field: Locator) {
  await expectDrawnOnce(error, 'left')
  const [errorBox, fieldBox] = [await readSettledBox(error), await readSettledBox(field)]
  expect(errorBox.height, 'the error is on one line').toBeLessThanOrEqual(ONE_LINE_PX)
  expect(errorBox.y, 'the error starts below the field').toBeGreaterThanOrEqual(fieldBox.y + fieldBox.height - 1)
  expect(errorBox.x, 'the error starts where the field does').toBeCloseTo(fieldBox.x, 0)
  expect(errorBox.width, 'the error takes the width of the field').toBeCloseTo(fieldBox.width, 0)
}

async function expectBesideLabel(error: Locator, label: Locator, field: Locator) {
  await expectDrawnOnce(error, 'right')
  const [errorBox, labelBox, fieldBox] = [await readSettledBox(error), await readSettledBox(label), await readSettledBox(field)]
  expect(errorBox.height, 'the error is on one line').toBeLessThanOrEqual(ONE_LINE_PX)
  expect(errorBox.y + errorBox.height, 'the error ends above the field').toBeLessThanOrEqual(fieldBox.y)
  expect(errorBox.x, 'the error starts after the label').toBeGreaterThanOrEqual(labelBox.x + labelBox.width)
}

async function expectLevel(one: Locator, other: Locator) {
  const [oneBox, otherBox] = [await readSettledBox(one), await readSettledBox(other)]
  expect(Math.abs(oneBox.y - otherBox.y)).toBeLessThanOrEqual(1)
}

test('says a date error under the date at every width, level with the fields beside it', async ({ page, request }) => {
  const user = await signUpUser(request)
  await createAccount(request, user, { name: 'Everyday' })
  await logInViaApi(page, user)
  await page.setViewportSize(DESKTOP)
  await openPage(page, '/transactions')
  const dialog = await openModal(page, ['Add transaction'], 'Add transaction')
  const date = await fillDate(dialog, 'Date', ['1899', '12', '31'])
  const amount = dialog.getByLabel('Amount', { exact: true })
  await amount.click()
  const error = await errorOf(page, date.getByRole('textbox', { name: 'Year', exact: true }))
  await expect(error).toHaveText(/^Must be on or after Jan\s1,\s1900$/)
  await expect(error).toHaveCount(1)
  await expectUnderField(error, date)
  await expectLevel(date, amount)

  // It would fit beside the label here, and stays where every other date says its error
  await page.setViewportSize(PHONE)
  await expectUnderField(error, date)

  await fillDate(dialog, 'Date', ['2020', '01', '02'])
  await amount.click()
  await expect(dialog.getByRole('alert').filter({ hasText: 'Must be on or after' })).toHaveCount(0)
})

test('keeps the filter dates level while either has an error under it', async ({ page, request }) => {
  const user = await signUpUser(request)
  await createAccount(request, user, { name: 'Everyday' })
  await logInViaApi(page, user)
  await page.setViewportSize(DESKTOP)
  // Fixed so the To date typed below is always more than ten years ahead
  await page.clock.setFixedTime('2026-06-15T16:00:00Z')
  await openPage(page, '/transactions')
  const panel = await openFilters(page, 'Transaction')
  await selectFacet(page, panel, 'Date')
  const from = await fillDate(panel, 'From', ['1850', '01', '01'])
  const to = await fillDate(panel, 'To', ['2050', '01', '02'])
  const yearOf = (group: Locator) => group.getByRole('textbox', { name: 'Year', exact: true })
  await expectUnderField(await errorOf(page, yearOf(from)), from)
  await expectUnderField(await errorOf(page, yearOf(to)), to)
  await expectLevel(from, to)

  await fillDate(panel, 'From', ['2020', '01', '01'])
  await expect(yearOf(from)).not.toHaveAttribute('aria-invalid', 'true')
  await expectUnderField(await errorOf(page, yearOf(to)), to)
  await expectLevel(from, to)
})

test('moves an error too long for its label row under the field, and back beside the label once there is room', async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await page.setViewportSize(DESKTOP)
  await openPage(page, '/budgets')
  await page.getByRole('button', { name: 'New budget', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Add budget', exact: true })
  const name = dialog.getByLabel('Name', { exact: true })
  const length = dialog.getByLabel('Period length')

  // A refused press marks every field that is missing or wrong. It comes before the date is refused, since
  // that alone makes the button unavailable
  await length.fill('')
  await dialog.getByTestId('budget-submit').click()
  const start = await fillDate(dialog, 'First period start', ['1899', '12', '31'])
  await name.click()

  const lengthError = await errorOf(page, length)
  await expectBesideLabel(await errorOf(page, name), dialog.locator('label', { hasText: /^Name$/ }), name)
  await expectUnderField(lengthError, length)
  await expectUnderField(await errorOf(page, start.getByRole('textbox', { name: 'Year', exact: true })), start)
  await expectLevel(length, start)

  await page.setViewportSize(PHONE)
  await expectBesideLabel(lengthError, dialog.locator('label', { hasText: 'Period length' }), length)
  await page.setViewportSize(DESKTOP)
  await expectUnderField(lengthError, length)
})
