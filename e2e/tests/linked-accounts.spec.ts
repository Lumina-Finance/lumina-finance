import { expect, test, type Locator, type Page } from '@playwright/test'

import {
  asUser,
  createAccount,
  createTransaction,
  daysFromTodayInTestTimezone,
  formatToday,
  signUpUser,
  startOfDayInTestTimezone,
  todayInTestTimezone,
} from '../support/api'
import { chooseFromDropdown, logInViaApi, openModal, openPage, readSettledBox, typeDate, waitForInitialFocus } from '../support/app'
import { addImportedItem, answerLinksWith, linkToSampleBankAccount } from '../support/bankSync'
import { faintestText } from '../support/contrast'
import { getAccountRow } from '../support/selectors'
import { AT_EVERY_SIZE_NEEDS_BANK_SYNC, NEEDS_BANK_SYNC } from '../support/bankSyncServer'
import { API_BASE_URL } from '../support/target'

// Also checks the accounts list names a linked account's bank where the account chose no institution.
// Runs on desktop only, apart from the new manual entry's refusal, the refused move and the greyed Delete.
// Those run at every size, since the transaction modal's fields, messages and reasons sit differently at
// each width. The struck day's reason and the bulk delete run on desktop alone, since they read nothing
// that depends on width

// A linked account's bank supplies its transactions from the import start through today, so the
// transaction modal refuses those days, a bank transaction can't leave the account or be deleted, and
// the account can't be archived until it is unlinked.
//
// Each test links its account on the server through the fake SimpleFIN Bridge, so the server refuses
// what the browser should, and the requests sent show which refusals were the browser's own. Those
// checking that archiving waits only on a link that can be read link nothing
const SAMPLE_CHEQUING = 'Everyday Chequing'

// Where the accounts list keeps its grouping choice
const ACCOUNT_GROUPING_KEY = 'lumina:settings:accountGrouping'

// A sample item dated 9 days before the Bridge's today. An import from 10 days back brings it in
// even when the Bridge's UTC day has moved on from the test timezone's
const SAMPLE_COFFEE = 'EFTPOS BEAN THERE CAFE'
const IMPORT_START_DAYS_AGO = 10

// A struck calendar day gives the reason alone, and the form's message adds the step to take instead
const REASON_FROM_TODAY = `Bank sync adds this account's transactions from ${formatToday()} to today, so they can't be added by hand`
const MESSAGE_FROM_TODAY = `${REASON_FROM_TODAY}. Please choose an earlier date or another account.`
const MOVE_REFUSAL = 'While the account is linked, transactions from SimpleFIN stay in Everyday'
const ARCHIVE_LINKED_REASON = 'This account is linked to SimpleFIN. Please unlink the account first.'
const DELETE_LINKED_REASON = 'Imported from SimpleFIN. While Everyday is linked, please edit this transaction instead'
const BULK_DELETE_LINKED_REASON = "While Everyday is linked, you can't delete transactions from SimpleFIN"

// Where the pointer first rests on Delete, measured in from the button's top-left corner, and how far
// it then moves down to see the reason follow, staying inside the button's 40px height. A move
// sideways can leave the reason pinned to the screen's edge, since it sits left of the cursor
const POINTER_INSET_PX = 10
const POINTER_STEP_PX = 20

// The layout puts Date, Currency and Amount side by side from this width
const FIELD_ROW_MIN_WIDTH = 640

/**
 * Opens Add Transaction from an account's page with that account chosen. Picked rather than assumed,
 * since the modal takes its default from the accounts it has loaded by the time it opens
 */
async function openAddTransaction(page: Page, accountName: string): Promise<Locator> {
  const dialog = await openModal(page, ['Add transaction'], 'Add transaction')
  await chooseFromDropdown(dialog, 'Account', accountName)
  return dialog
}

type Box = { x: number; y: number; width: number; height: number }

async function getBox(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox()
  if (!box) throw new Error('the element has no box on screen')
  return box
}

/**
 * Reads how opaque the cursor tooltip showing this text is. The tooltip fades its outer box, the one
 * hidden from assistive technology, while the text inside keeps an opacity of 1 throughout
 */
async function readTooltipOpacity(text: Locator): Promise<string> {
  return text.evaluate((node) => {
    const tooltip = node.closest('[aria-hidden="true"]')
    if (!tooltip) throw new Error('the text is not inside a cursor tooltip')
    return getComputedStyle(tooltip).opacity
  })
}

/**
 * Reads the Archive row's look: the pointer over it, how opaque the whole row is, and how opaque the text
 * inside it is. A row faded as a whole fades its focus ring with it, so a held switch that stays focusable
 * fades its text alone
 */
async function readArchiveRow(archive: Locator): Promise<{ cursor: string; row: string; text: string }> {
  return archive.evaluate((input) => {
    const label = input.closest('label')
    if (!label?.firstElementChild) throw new Error('the switch is not inside the Archive row')
    return {
      cursor: getComputedStyle(label).cursor,
      row: getComputedStyle(label).opacity,
      text: getComputedStyle(label.firstElementChild).opacity,
    }
  })
}

/** Opens the account's Edit modal from its page */
async function openEditAccount(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Edit account', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit account', exact: true })
  await expect(dialog).toBeVisible()
  return dialog
}

/**
 * Types a date into the modal's date field and leaves the field, as a user does. Clicking Notes leaves
 * it, and leaving the field is what lets the form show a refusal of the date
 */
async function enterDate(page: Page, dialog: Locator, date: string): Promise<void> {
  await typeDate(page, 'Date', date)
  await dialog.getByLabel('Notes').click()
}

// A stand-in can still be fetching for the page when a test ends. That would otherwise surface as an
// error outside any test
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

// One linked account serves the struck day's reason and the refused entry. The reason's press creates
// nothing, so it goes first and on desktop only. The entry's save creates a transaction, so it comes last
test('refuses a struck calendar day and a new manual entry on the days a linked account’s bank supplies', AT_EVERY_SIZE_NEEDS_BANK_SYNC, async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday' })
  await linkToSampleBankAccount(request, user, { accountId: account.id, bankAccountName: SAMPLE_CHEQUING })
  await logInViaApi(page, user)

  // The struck day's reason is the same at every size, so only desktop reads it
  if (test.info().project.name === 'desktop') {
    await test.step('says why a struck calendar day is refused when it is pressed', async () => {
      await openPage(page, `/accounts/${account.id}`)

      const dialog = await openAddTransaction(page, 'Everyday')
      await dialog.getByRole('button', { name: 'Open calendar' }).click()
      const calendar = page.getByRole('dialog', { name: 'Choose date', exact: true })
      const todayCell = calendar.locator(`[data-iso="${todayInTestTimezone()}"]`)
      const tomorrowCell = calendar.locator(`[data-iso="${daysFromTodayInTestTimezone(1)}"]`)
      const reason = page.getByTestId('disabled-reason-tooltip').filter({ hasText: REASON_FROM_TODAY })

      // A screen reader hears the reason on the struck day, and a day the bank has not supplied has none
      await expect(todayCell).toHaveAttribute('aria-disabled', 'true')
      await expect(todayCell).toHaveAccessibleDescription(REASON_FROM_TODAY)
      await expect(tomorrowCell).not.toHaveAttribute('aria-describedby')
      await expect(reason).toHaveCount(0)

      // A press shows the reason and picks nothing, so the calendar stays open on the same day
      // Forced, since Playwright waits for an aria-disabled control to become enabled before it clicks. A forced press
      // skips the wait for the day to stop moving too, so it waits for the calendar to finish easing in first
      await readSettledBox(todayCell)
      await todayCell.click({ force: true })
      await expect(reason).toHaveCSS('opacity', '1')
      await expect(calendar).toBeVisible()
      await expect(todayCell).toHaveAttribute('aria-pressed', 'true')

      // Escape puts only the reason away, and Enter on the focused day brings it back without picking it
      await page.keyboard.press('Escape')
      await expect(reason).toHaveCount(0)
      await expect(calendar).toBeVisible()
      await todayCell.focus()
      await page.keyboard.press('Enter')
      await expect(reason).toHaveCSS('opacity', '1')
      await expect(calendar).toBeVisible()
    })
  }

  await test.step('refuses a new manual entry on the days a linked account’s bank supplies', async () => {
    await openPage(page, `/accounts/${account.id}`)

    const dialog = await openAddTransaction(page, 'Everyday')
    const date = dialog.getByRole('group', { name: 'Date' })
    const currency = dialog.getByRole('combobox', { name: 'Currency' })
    const amount = dialog.getByRole('textbox', { name: 'Amount', exact: true })
    const message = dialog.getByRole('alert').filter({ hasText: MESSAGE_FROM_TODAY })

    // Every create sent, so one the browser refused would show up ahead of the one it let through
    const sentDates: unknown[] = []
    page.on('request', (sent) => {
      if (sent.url() === `${API_BASE_URL}/transactions` && sent.method() === 'POST') sentDates.push(sent.postDataJSON().dt)
    })

    // The date starts on today, the last day the bank supplies, so the message shows as soon as the
    // account is chosen, before anything else is filled in, and pressing Add still refuses the date
    await expect(message).toBeVisible()
    const year = date.getByRole('textbox', { name: 'Year' })
    await expect(year).toHaveAttribute('aria-invalid', 'true')
    await expect(year).toHaveAccessibleDescription(MESSAGE_FROM_TODAY)
    await chooseFromDropdown(dialog, 'Category', 'Groceries')
    await chooseFromDropdown(dialog, 'Merchant', 'Unknown')
    await amount.fill('12.34')
    await dialog.getByTestId('transaction-submit').click()

    // Under the whole row once the fields sit side by side, keeping Date, Currency and Amount level, and
    // between the date and the currency on a phone. Read once the message has finished opening, within
    // a pixel since its box starts where the row ends
    const isPlaced = async () => {
      const [dateBox, currencyBox, amountBox, messageBox] = await Promise.all([date, currency, amount, message].map(getBox))
      const isBelow = (box: Box, above: Box) => box.y >= above.y + above.height - 1
      return page.viewportSize()!.width >= FIELD_ROW_MIN_WIDTH
        ? isBelow(messageBox, amountBox)
        : isBelow(messageBox, dateBox) && isBelow(currencyBox, messageBox)
    }
    await expect.poll(isPlaced).toBe(true)

    // The calendar refuses today, and a later day the bank can't have supplied yet is taken
    await dialog.getByRole('button', { name: 'Open calendar' }).click()
    const todayCell = page.getByRole('button').and(page.locator(`[data-iso="${todayInTestTimezone()}"]`))
    const tomorrowCell = page.getByRole('button').and(page.locator(`[data-iso="${daysFromTodayInTestTimezone(1)}"]`))
    await expect(todayCell).toHaveAttribute('aria-disabled', 'true')
    await expect(tomorrowCell).not.toHaveAttribute('aria-disabled', 'true')

    // Today is the chosen day as well as a refused one, and its number stays readable, pointed at or not
    await expect(todayCell).toHaveAttribute('aria-pressed', 'true')
    expect((await faintestText(todayCell)).contrast).toBeGreaterThanOrEqual(4.5)
    await todayCell.hover()
    expect((await faintestText(todayCell)).contrast).toBeGreaterThanOrEqual(4.5)
    await tomorrowCell.click()
    await expect(message).toBeHidden()
    await expect(year).toHaveAttribute('aria-invalid', 'false')

    const created = page.waitForResponse((response) =>
      response.url() === `${API_BASE_URL}/transactions` && response.request().method() === 'POST')
    await dialog.getByTestId('transaction-submit').click()
    expect((await created).status()).toBe(201)
    await expect(dialog).toBeHidden()
    expect(sentDates).toEqual([daysFromTodayInTestTimezone(1)])
  })
})

test('refuses the days the other account’s bank supplies once a new transfer is recorded in both, naming it', NEEDS_BANK_SYNC, async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday' })
  const visa = await createAccount(request, user, { name: 'Visa' })
  await linkToSampleBankAccount(request, user, { accountId: visa.id, bankAccountName: 'Rewards Visa' })
  await logInViaApi(page, user)
  await openPage(page, `/accounts/${account.id}`)

  const dialog = await openAddTransaction(page, 'Everyday')
  await dialog.getByRole('tab', { name: 'Transfer', exact: true }).click()
  await chooseFromDropdown(dialog, 'Category', 'Transfer')
  await chooseFromDropdown(dialog, 'Money went to', 'Visa')
  await enterDate(page, dialog, todayInTestTimezone())

  // Recorded in both, the transfer writes a transaction into Visa too, so Visa's days count
  const recordInBoth = dialog.getByRole('checkbox', { name: /Record in both accounts/ })
  const message = dialog.getByRole('alert').filter({
    hasText: `Bank sync adds Visa's transactions from ${formatToday()} to today, so they can't be added by hand`,
  })
  await recordInBoth.check()
  await expect(message).toBeVisible()

  // Recorded in Everyday alone, it only notes where the money went
  await recordInBoth.uncheck()
  await expect(message).toBeHidden()
})

test.describe('with the browser in Tokyo and the profile in Toronto', () => {
  test.use({ timezoneId: 'Asia/Tokyo' })

  test('ends the days the bank supplies on today in the profile’s timezone', NEEDS_BANK_SYNC, async ({ page, request }) => {
    const user = await signUpUser(request)
    const account = await createAccount(request, user, { name: 'Everyday' })
    const today = todayInTestTimezone()
    const tomorrow = daysFromTodayInTestTimezone(1)
    await linkToSampleBankAccount(request, user, { accountId: account.id, bankAccountName: SAMPLE_CHEQUING })
    await logInViaApi(page, user)

    // An hour before tomorrow begins in Toronto, when it is already tomorrow afternoon in Tokyo
    await page.clock.install({ time: startOfDayInTestTimezone(tomorrow).getTime() - 3_600_000 })
    await openPage(page, `/accounts/${account.id}`)

    // The bank has supplied Toronto's today, and Tokyo's today is still to come in the profile
    const dialog = await openAddTransaction(page, 'Everyday')
    await dialog.getByRole('button', { name: 'Open calendar' }).click()
    const dayCell = (iso: string) => page.getByRole('button').and(page.locator(`[data-iso="${iso}"]`))
    await expect(dayCell(today)).toHaveAttribute('aria-disabled', 'true')
    await expect(dayCell(tomorrow)).not.toHaveAttribute('aria-disabled', 'true')
  })
})

// A manual entry on a day the bank supplies can't be seeded on the server, since an import starts after
// the account's latest transaction and every write onto those days is refused, so this test answers the
// list of links with one importing from Jan 1, 2026 instead. The server then accepts every save, so a
// refusal seen here is the browser's own
test('lets an edit keep a date the linked account’s bank supplies, and refuses moving it to another such day', NEEDS_BANK_SYNC, async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday' })
  const id = await createTransaction(request, user, {
    accountId: account.id,
    categoryName: 'Groceries',
    amount: -4250,
    date: '2026-01-15',
  })
  await answerLinksWith(page, () => [account.id])
  await logInViaApi(page, user)
  await openPage(page, `/accounts/${account.id}`)
  const row = page.getByTestId(`transaction-row-${id}`)
  const dialog = page.getByRole('dialog', { name: 'Edit transaction', exact: true })
  const message = dialog.getByRole('alert').filter({ hasText: "Bank sync adds this account's transactions from Jan 1, 2026 to today" })

  // Changing only the notes dates nothing anew, so it saves where the transaction already sits
  await row.click()
  await waitForInitialFocus(page, dialog)
  await dialog.getByLabel('Notes').fill('Receipt checked')
  const notesSaved = page.waitForResponse((response) =>
    response.url() === `${API_BASE_URL}/transactions/${id}` && response.request().method() === 'PATCH')
  await dialog.getByTestId('transaction-submit').click()
  expect((await notesSaved).status()).toBe(200)
  await expect(dialog).toBeHidden()

  // Every save sent from here on, so one the browser refused would show up ahead of the one it let through
  const sentDates: unknown[] = []
  page.on('request', (sent) => {
    if (sent.url() === `${API_BASE_URL}/transactions/${id}` && sent.method() === 'PATCH') sentDates.push(sent.postDataJSON().dt)
  })

  await row.click()
  await enterDate(page, dialog, '2026-01-16')
  await expect(message).toBeVisible()
  await dialog.getByTestId('transaction-submit').click()
  await expect(dialog).toBeVisible()

  // The day before the import start is the user's own to fill
  await enterDate(page, dialog, '2025-12-31')
  await expect(message).toBeHidden()
  const dateSaved = page.waitForResponse((response) =>
    response.url() === `${API_BASE_URL}/transactions/${id}` && response.request().method() === 'PATCH')
  await dialog.getByTestId('transaction-submit').click()
  expect((await dateSaved).status()).toBe(200)
  await expect(dialog).toBeHidden()
  expect(sentDates).toEqual(['2025-12-31'])
})

// One import of the bank's coffee serves three refusals. The bulk delete's ticked pair and the refused
// move run first, since the move's save changes the coffee's day. The single Delete comes last, since it
// unlinks and deletes the coffee. The bulk delete reads nothing that depends on the width, so only desktop
// runs it. The move and the single Delete run at every size. Every step opens the page afresh
test('keeps a bank transaction in its linked account and greys out Delete on it', AT_EVERY_SIZE_NEEDS_BANK_SYNC, async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday' })
  await createAccount(request, user, { name: 'Savings' })
  const manualDate = daysFromTodayInTestTimezone(-(IMPORT_START_DAYS_AGO + 2))
  const manual = await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -1500, date: manualDate })
  await linkToSampleBankAccount(request, user, {
    accountId: account.id,
    bankAccountName: SAMPLE_CHEQUING,
    startDate: daysFromTodayInTestTimezone(-IMPORT_START_DAYS_AGO),
  })
  const { id, date: bankDate } = await addImportedItem(request, user, account.id, SAMPLE_COFFEE)
  const correctedDate = daysFromTodayInTestTimezone(-3)
  await logInViaApi(page, user)
  const isDesktop = test.info().project.name === 'desktop'

  if (isDesktop) {
    await test.step('greys out bulk Delete with its reason while a ticked bank transaction is in a linked account', async () => {
      await openPage(page, `/accounts/${account.id}`)

      // Every bulk delete sent, so one the browser should have held back shows up
      const deletesSent: string[] = []
      page.on('request', (sent) => {
        if (sent.url() === `${API_BASE_URL}/transactions/bulk/delete`) deletesSent.push(sent.url())
      })

      await page.getByRole('button', { name: 'Select transactions', exact: true }).click()
      await page.getByRole('checkbox', { name: new RegExp(`^Select .+ on ${manualDate}$`) }).check()
      const deleteAction = page.getByRole('button', { name: 'Delete the selected transactions', exact: true })
      await expect(deleteAction).not.toHaveAttribute('aria-disabled')

      // Ticking the bank transaction beside the manual one refuses the pair, saying why on Delete itself
      await page.getByRole('checkbox', { name: new RegExp(`^Select .+ on ${bankDate}$`) }).check()
      await expect(deleteAction).toHaveAttribute('aria-disabled', 'true')
      await expect(deleteAction).toHaveAccessibleDescription(BULK_DELETE_LINKED_REASON)
      const reason = page.getByText(BULK_DELETE_LINKED_REASON).filter({ visible: true })
      await deleteAction.hover({ position: { x: POINTER_INSET_PX, y: POINTER_INSET_PX } })
      await expect.poll(() => readTooltipOpacity(reason)).toBe('1')

      // Forced, because the button is marked unavailable and pressing it anyway is what is checked
      await deleteAction.click({ force: true })
      await expect(page.getByRole('dialog')).toHaveCount(0)
      expect(deletesSent).toEqual([])
      await expect(page.getByTestId(`transaction-row-${manual}`)).toBeVisible()
    })
  }

  await test.step('keeps a bank transaction in its linked account, refusing the move on the account field', async () => {
    await openPage(page, `/accounts/${account.id}`)
    const dialog = page.getByRole('dialog', { name: 'Edit transaction', exact: true })
    const refusal = dialog.getByRole('alert').filter({ hasText: MOVE_REFUSAL })

    const sentDates: unknown[] = []
    page.on('request', (sent) => {
      if (sent.url() === `${API_BASE_URL}/transactions/${id}` && sent.method() === 'PATCH') sentDates.push(sent.postDataJSON().dt)
    })

    // The bank's own date is the bank's to correct, so another day it supplies is taken
    await page.getByTestId(`transaction-row-${id}`).click()
    await enterDate(page, dialog, correctedDate)

    // Leaving the account is refused on its field, and a save sends nothing
    await chooseFromDropdown(dialog, 'Account', 'Savings')
    await expect(refusal).toBeVisible()
    await expect(dialog.getByRole('combobox', { name: 'Account' })).toHaveAttribute('aria-invalid', 'true')

    // Beside the label with the row's gap between them, at every width, once it has slid into place
    const label = dialog.locator('label[for="txn-account"]')
    await expect.poll(async () => {
      const [labelBox, refusalBox] = await Promise.all([getBox(label), getBox(refusal)])
      return Math.round(refusalBox.x - (labelBox.x + labelBox.width))
    }).toBeGreaterThanOrEqual(12)
    await dialog.getByTestId('transaction-submit').click()
    await expect(dialog).toBeVisible()

    await chooseFromDropdown(dialog, 'Account', 'Everyday')
    await expect(refusal).toBeHidden()
    const saved = page.waitForResponse((response) =>
      response.url() === `${API_BASE_URL}/transactions/${id}` && response.request().method() === 'PATCH')
    await dialog.getByTestId('transaction-submit').click()
    expect((await saved).status()).toBe(200)
    await expect(dialog).toBeHidden()
    expect(sentDates).toEqual([correctedDate])
  })

  await test.step('greys out Delete on a bank transaction with its reason while the account is linked, and deletes it once unlinked', async () => {
    await openPage(page, `/accounts/${account.id}`)
    const dialog = page.getByRole('dialog', { name: 'Edit transaction', exact: true })
    const remove = dialog.getByTestId('transaction-delete')

    // Every delete sent, so one the browser should have held back shows up
    const deletesSent: string[] = []
    page.on('request', (sent) => {
      if (sent.url() === `${API_BASE_URL}/transactions/${id}` && sent.method() === 'DELETE') deletesSent.push(sent.url())
    })

    await page.getByTestId(`transaction-row-${id}`).click()
    await expect(remove).toHaveAttribute('aria-disabled', 'true')
    await expect(remove).toHaveAccessibleDescription(DELETE_LINKED_REASON)

    // Pointing at Delete shows the reason, and it follows the cursor down the button. Hovering waits for
    // Delete to stop moving, so the pointer lands where it is aimed once the modal has grown in
    const reason = page.getByText(DELETE_LINKED_REASON).filter({ visible: true })
    await remove.hover({ position: { x: POINTER_INSET_PX, y: POINTER_INSET_PX } })
    await expect.poll(() => readTooltipOpacity(reason)).toBe('1')
    const shownAt = await getBox(reason)
    await remove.hover({ position: { x: POINTER_INSET_PX, y: POINTER_INSET_PX + POINTER_STEP_PX } })
    await expect.poll(async () => Math.round((await getBox(reason)).y - shownAt.y)).toBe(POINTER_STEP_PX)

    // Pressed twice, since the first press of a free Delete only asks to confirm and the second is the
    // one that sends. Forced, because the button is marked unavailable and pressing it anyway is what is
    // checked
    await remove.click({ force: true })
    await remove.click({ force: true })
    await expect(dialog).toBeVisible()
    expect(deletesSent).toEqual([])
    await expect(remove).toHaveAccessibleName('Delete')

    // The app keeps what it last read across a reload, so this load starts without that copy and reads
    // the list afresh, as it does once unlinking refreshes it
    const unlinked = await request.delete(`${API_BASE_URL}/accounts/${account.id}/bank-link`, { headers: asUser(user) })
    expect(unlinked.ok()).toBe(true)
    await page.addInitScript(() => localStorage.removeItem('lumina:query-cache'))
    await openPage(page, `/accounts/${account.id}`)
    await page.getByTestId(`transaction-row-${id}`).click()
    await expect(remove).not.toHaveAttribute('aria-disabled')
    await remove.click()
    await expect(remove).toHaveAccessibleName('Yes, delete')
    const deleted = page.waitForResponse((response) =>
      response.url() === `${API_BASE_URL}/transactions/${id}` && response.request().method() === 'DELETE')
    await remove.click()
    expect((await deleted).status()).toBe(204)
    await expect(dialog).toBeHidden()
    await expect(page.getByTestId(`transaction-row-${id}`)).toBeHidden()
  })
})

// One linked account with a later-dated transaction serves the focus on Archive instead and what greys
// Archive out. The link goes first and the later-dated transaction last, so what blocks archiving is
// first the link and the transaction together, then the transaction alone with the account unlinked, then
// nothing. Every step opens the page afresh
test('greys out Archive on a linked account, and offers it again once unlinked', NEEDS_BANK_SYNC, async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday' })
  const laterId = await createTransaction(request, user, {
    accountId: account.id,
    categoryName: 'Groceries',
    amount: -4250,
    date: daysFromTodayInTestTimezone(3),
  })
  await linkToSampleBankAccount(request, user, { accountId: account.id, bankAccountName: SAMPLE_CHEQUING })
  await logInViaApi(page, user)
  const dialog = page.getByRole('dialog', { name: 'Edit account', exact: true })
  const archive = dialog.getByRole('switch', { name: /^Archive account/ })
  const warning = dialog.getByText('Balance will be set to zero')
  const archiveInstead = dialog.getByRole('button', { name: 'Archive instead', exact: true })
  const archiveReason = dialog.getByText(ARCHIVE_LINKED_REASON, { exact: true })

  // Held back through aria-disabled, Archive instead still takes focus, as it does for an account with
  // later-dated transactions, so its reason can be read from the keyboard
  await test.step('focuses the held Archive instead, as with later-dated transactions, when the delete panel opens on a linked account', async () => {
    await openPage(page, `/accounts/${account.id}`)
    await openEditAccount(page)

    // Pressed once the link has been read, since a link still loading disables Archive instead outright
    await expect(archive).toBeDisabled()
    const trash = dialog.getByRole('button', { name: 'Delete account', exact: true })
    await trash.focus()
    await trash.press('Enter')

    await expect(archiveInstead).toHaveAttribute('aria-disabled', 'true')
    await expect(archiveInstead).toBeFocused()
    await expect(archiveInstead).toHaveAccessibleDescription(ARCHIVE_LINKED_REASON)
  })

  await test.step('greys out Archive with its reason while the account is linked', async () => {
    await openPage(page, `/accounts/${account.id}`)
    await page.getByRole('button', { name: 'Edit account', exact: true }).click()
    await expect(archive).toBeDisabled()
    await expect(archive).toHaveAccessibleDescription(ARCHIVE_LINKED_REASON)

    // The link's reason fades the row's text alone, so the focus ring on the switch stays at full strength
    await expect.poll(() => readArchiveRow(archive)).toEqual({ cursor: 'not-allowed', row: '1', text: '0.6' })

    // A later-dated transaction would block archiving too, but the switch gives one reason at a time
    await expect(dialog.getByText(/future dated transactions/)).toHaveCount(0)

    // The reason is not printed in the dialogue. Only the hidden description holds it, and a tooltip shows it
    await expect(archiveReason).toBeHidden()

    // A press can't change the switch, so pointing at its row leaves the track as it rests. The hover rule
    // sets the fill properties at once, so reading them needs no wait for the colour to transition
    const row = dialog.getByText('Archive account', { exact: true })
    const trackFill = () =>
      archive.evaluate((input) => {
        const style = getComputedStyle(input.nextElementSibling as Element)
        return [style.getPropertyValue('--app-switch-off'), style.getPropertyValue('--app-switch-on'), style.backgroundColor]
      })
    const restingFill = await trackFill()
    await row.hover()
    expect(await trackFill()).toEqual(restingFill)
    await expect(
      page.getByTestId('disabled-reason-tooltip').filter({ hasText: ARCHIVE_LINKED_REASON }),
    ).toHaveCSS('opacity', '1')

    // Forced, because the switch is marked unavailable and pressing it anyway is what is checked
    await row.click({ force: true })
    await expect(archive).not.toBeChecked()
    await expect(warning).toBeHidden()

    // Deleting offers archiving instead, and that is unavailable for the same reason
    await dialog.getByRole('button', { name: 'Delete account', exact: true }).click()
    await expect(archiveInstead).toHaveAttribute('aria-disabled', 'true')
    await expect(archiveInstead).toHaveAccessibleDescription(ARCHIVE_LINKED_REASON)
  })

  // With no link to hold it, only the later-dated transactions block archiving, and the switch is held back
  // the same way, so its text fades alone
  await test.step('fades the Archive row’s text alone when later-dated transactions block it', async () => {
    // The app keeps what it last read across a reload, so this load starts without that copy and reads
    // the link afresh, as it does once unlinking refreshes it
    const unlinked = await request.delete(`${API_BASE_URL}/accounts/${account.id}/bank-link`, { headers: asUser(user) })
    expect(unlinked.ok()).toBe(true)
    await page.addInitScript(() => localStorage.removeItem('lumina:query-cache'))
    await openPage(page, `/accounts/${account.id}`)
    await expect(page.getByRole('button', { name: /^Bank sync: No bank link/ })).toBeVisible()
    await page.getByRole('button', { name: 'Edit account', exact: true }).click()

    await expect(archive).toBeDisabled()
    await expect.poll(() => readArchiveRow(archive)).toEqual({ cursor: 'not-allowed', row: '1', text: '0.6' })
  })

  await test.step('offers it again once unlinked', async () => {
    // Without the later-dated transaction, unlinking is all archiving waits on
    const deleted = await request.delete(`${API_BASE_URL}/transactions/${laterId}`, { headers: asUser(user) })
    expect(deleted.ok()).toBe(true)
    await openPage(page, `/accounts/${account.id}`)

    // The switch is held back until the link is read, so the read has to arrive first
    await expect(page.getByRole('button', { name: /^Bank sync: No bank link/ })).toBeVisible()
    await page.getByRole('button', { name: 'Edit account', exact: true }).click()
    await expect(archive).toBeEnabled()
    await expect(archive).toHaveAccessibleDescription('')
    await dialog.getByText('Archive account', { exact: true }).click()
    await expect(archive).toBeChecked()
    await expect(warning).toBeVisible()

    // Archive instead is offered again too
    await dialog.getByRole('button', { name: 'Delete account', exact: true }).click()
    await expect(archiveInstead).not.toHaveAttribute('aria-disabled')
  })
})

// One user with three accounts serves the three reads of the link, each answered or held as its step
// needs. Every step opens its own account's page and lifts its answers before the next
test('decides Archive from how an account’s link reads, across three kinds of account', NEEDS_BANK_SYNC, async ({ page, request }) => {
  const user = await signUpUser(request)
  const linked = await createAccount(request, user, { name: 'Everyday' })
  const failing = await createAccount(request, user, { name: 'Failing' })
  const archivedAccount = await createAccount(request, user, { name: 'Archived' })
  await linkToSampleBankAccount(request, user, { accountId: linked.id, bankAccountName: SAMPLE_CHEQUING })
  const archived = await request.patch(`${API_BASE_URL}/accounts/${archivedAccount.id}`, { headers: asUser(user), data: { is_archived: true } })
  expect(archived.ok()).toBe(true)
  await logInViaApi(page, user)

  await test.step('holds Archive back until the link has been read, so a linked account is never offered it', async () => {
    // The page and its edit modal share one read of the link, held until both controls have been checked
    let releaseRead = () => {}
    const readReleased = new Promise<void>((resolve) => { releaseRead = resolve })
    await page.route(`${API_BASE_URL}/accounts/${linked.id}/bank-link`, async (route) => {
      await readReleased
      await route.fallback()
    })
    await openPage(page, `/accounts/${linked.id}`)
    await page.getByRole('button', { name: 'Edit account', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Edit account', exact: true })
    const archive = dialog.getByRole('switch', { name: /^Archive account/ })
    await dialog.getByRole('button', { name: 'Delete account', exact: true }).click()
    const archiveInstead = dialog.getByRole('button', { name: 'Archive instead', exact: true })
    await expect(archive).toBeDisabled()
    await expect(archiveInstead).toBeDisabled()

    // The switch is held with no reason yet, so its row is not faded, but it refuses a press as it will with one
    await expect.poll(() => readArchiveRow(archive)).toEqual({ cursor: 'not-allowed', row: '1', text: '1' })

    releaseRead()
    await expect(archive).toHaveAccessibleDescription(ARCHIVE_LINKED_REASON)
    await expect(archiveInstead).toHaveAccessibleDescription(ARCHIVE_LINKED_REASON)
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  })

  // The server refuses to archive a linked account with its reason, so a link that can't be read leaves it to
  await test.step('offers Archive once the link fails to load', async () => {
    await page.route(`${API_BASE_URL}/accounts/${failing.id}/bank-link`, (route) =>
      route.fulfill({ status: 500, json: { detail: 'Internal Server Error' } }))
    await openPage(page, `/accounts/${failing.id}`)
    await expect(page.getByRole('button', { name: "Bank sync: Status unavailable. Open bank link" })).toBeVisible()
    const dialog = await openEditAccount(page)
    await dialog.getByRole('button', { name: 'Delete account', exact: true }).click()

    await expect(dialog.getByRole('switch', { name: /^Archive account/ })).toBeEnabled()
    await expect(dialog.getByRole('button', { name: 'Archive instead', exact: true })).toBeEnabled()
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  })

  // An archived account can't be linked, so bringing it back never waits on its link
  await test.step('offers to bring an archived account back while its link is still being read', async () => {
    // Never answered, so the link is still being read whenever the switch is checked
    await page.route(`${API_BASE_URL}/accounts/${archivedAccount.id}/bank-link`, () => {})
    await openPage(page, `/accounts/${archivedAccount.id}`)
    const dialog = await openEditAccount(page)

    await expect(dialog.getByRole('switch', { name: /^Archive account/ })).toBeChecked()
    await expect(dialog.getByRole('switch', { name: /^Archive account/ })).toBeEnabled()
  })
})

test('names a linked account’s bank in the accounts list where the account chose no institution', NEEDS_BANK_SYNC, async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday' })
  await createAccount(request, user, { name: 'Rainy day savings', accountType: 'savings' })
  await linkToSampleBankAccount(request, user, { accountId: account.id, bankAccountName: SAMPLE_CHEQUING })
  await logInViaApi(page, user)
  const everyday = getAccountRow(page, 'Everyday')
  const savings = getAccountRow(page, 'Rainy day savings')
  const bankGroup = page.getByRole('heading').filter({ hasText: /^Harbour Bank/ })
  const unfiledGroup = page.getByRole('heading').filter({ hasText: /^No institution/ })

  // A page that has read the links keeps them when a later read fails, so this runs before any read
  await test.step('lists every account under No institution when the links can’t be read', async () => {
    await page.addInitScript((key) => localStorage.getItem(key) ?? localStorage.setItem(key, 'institution'), ACCOUNT_GROUPING_KEY)
    await page.route(`${API_BASE_URL}/bank-sync/links`, (route) => route.fulfill({ status: 500, json: {} }))
    await openPage(page, '/accounts')
    await expect(unfiledGroup).toContainText('2 accounts')
    await expect(bankGroup).toHaveCount(0)
    await page.unroute(`${API_BASE_URL}/bank-sync/links`)
  })

  await test.step('lists the linked account under its bank when grouped by institution, and finds it by the bank’s name', async () => {
    await openPage(page, '/accounts')
    await expect(bankGroup).toContainText('1 account')
    await expect(unfiledGroup).toContainText('1 account')

    await page.getByPlaceholder('Search accounts...').fill('harbour')
    await expect(everyday).toBeVisible()
    await expect(savings).toHaveCount(0)
  })

  await test.step('names the bank under the linked account’s name when grouped by type', async () => {
    await page.evaluate((key) => localStorage.setItem(key, 'type'), ACCOUNT_GROUPING_KEY)
    await openPage(page, '/accounts')
    await expect(everyday).toContainText('Harbour Bank')
    await expect(savings).toContainText('No institution')
  })
})
