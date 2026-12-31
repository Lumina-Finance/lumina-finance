import { expect, test, type Locator, type Page, type Request } from '@playwright/test'

import { asUser, createAccount, signUpUser } from '../support/api'
import { logInViaApi, nextFrame, openModal, openPage, openPageAfterFirstCacheCheck, readSettledBox } from '../support/app'
import { openSecurityFields } from '../support/settings'
import { API_BASE_URL } from '../support/target'
import { linkToSampleBankAccount, WORKER_RESULT_TIMEOUT_MS } from '../support/bankSync'
import { NEEDS_BANK_SYNC } from '../support/bankSyncServer'

// Runs on desktop only, and the tap tests set up a touch screen of their own. A control for an action the
// server has paused is greyed with the server's sentence as its tooltip. The backend tests compare that
// sentence with the refusal's, so the page is given the answer here and checked for what it does with it:
// grey the control without taking it out of the keyboard order, show the sentence on hover, keyboard
// focus and tap, and send nothing when it is pressed

const PAUSED_SENTENCE = 'This is paused for your account'
const TOOLTIP = 'disabled-reason-tooltip'

/** Answers every ask about the action with a closed one, as the server does while a limit holds it */
async function pauseAction(page: Page, action: string) {
  await page.route('**/me/action-status?*', (route) =>
    route.fulfill({ json: { actions: { [action]: { open: false, reason: PAUSED_SENTENCE, reopens_at: null } } } }),
  )
}

/** Expects the tooltip to be faded out, or gone from the page once its fade has ended */
async function expectFadedOut(tooltip: Locator) {
  await expect.poll(() => tooltip.evaluateAll((nodes) => nodes.every((node) => getComputedStyle(node).opacity === '0'))).toBe(true)
}

/** Records every request the page sends to a path, to be read after a request that must have been seen */
function recordRequests(page: Page, method: string, path: RegExp) {
  const sent: Request[] = []
  page.on('request', (request) => {
    if (request.method() === method && path.test(new URL(request.url()).pathname)) sent.push(request)
  })
  return sent
}

/** The control is greyed but in the keyboard order, and the sentence is what describes it */
async function expectGreyedOut(control: Locator, timeout?: number) {
  await expect(control).toHaveAttribute('aria-disabled', 'true', { timeout })
  await expect(control).not.toHaveAttribute('disabled')
  await expect(control).toHaveAccessibleDescription(PAUSED_SENTENCE)
}

/** The mouse and the keyboard each show the sentence, and a press by click, Enter and Space does nothing itself */
async function expectSentenceOnHoverAndFocus(page: Page, control: Locator) {
  const tooltip = page.getByTestId(TOOLTIP).filter({ hasText: PAUSED_SENTENCE })
  await control.hover()
  await expect(tooltip).toHaveCSS('opacity', '1')
  await page.mouse.move(0, 0)
  await expectFadedOut(tooltip)

  // The control stays in the keyboard order, and focus shows the sentence
  await control.focus()
  await expect(control).toBeFocused()
  await expect(tooltip).toHaveCSS('opacity', '1')

  await control.click({ force: true })
  await page.keyboard.press('Enter')
  await page.keyboard.press('Space')
}

/** Opens a dropdown with its shortcut, types to filter it and chooses the highlighted option with Enter */
async function chooseByKeys(page: Page, modal: Locator, shortcut: string, search: string, option: string) {
  await page.keyboard.press(shortcut)
  await expect(modal.getByRole('combobox', { expanded: true })).toHaveCount(1)
  await expect(modal.getByRole('textbox', { name: /^Search / }).and(page.locator(':focus'))).toHaveCount(1)
  await page.keyboard.type(search)
  await expect(modal.getByRole('option', { name: option, exact: true })).toBeVisible()

  // A list of remote results answers Enter only once its search has caught up with the text, so it is
  // pressed again until the list closes
  await expect(async () => {
    if ((await modal.getByRole('combobox', { expanded: true }).count()) > 0) await page.keyboard.press('Enter')
    await expect(modal.getByRole('combobox', { expanded: true })).toHaveCount(0, { timeout: 1_000 })
  }).toPass({ timeout: 15_000 })
}

/**
 * Opens the action again and waits for the control to be whole. This is the fence for a press that must
 * do nothing while the action is paused: the same press then works, so a press that did nothing before
 * was held off by the pause and not by a page that never answered it
 */
async function reopenAction(page: Page, control: Locator) {
  await page.unroute('**/me/action-status?*')
  await page.reload()
  await expect(control).not.toHaveAttribute('aria-disabled', 'true')
}

/** Links an account to a sample bank account and returns its page's path, with the page signed in */
async function openLinkedAccount(page: Page, request: Parameters<typeof signUpUser>[0]) {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday' })
  await linkToSampleBankAccount(request, user, { accountId: account.id, bankAccountName: 'Everyday Chequing', balances: { balance: '0.00' } })
  await logInViaApi(page, user)
  return `/accounts/${account.id}`
}

/** Signs in a user with one account, so the transactions page offers Add transaction and Import */
async function signInWithAnAccount(page: Page, request: Parameters<typeof signUpUser>[0]) {
  const user = await signUpUser(request)
  await createAccount(request, user, { name: 'Everyday' })
  await logInViaApi(page, user)
  return user
}

test('greys out Sync now with the server sentence, and sends nothing when it is pressed', NEEDS_BANK_SYNC, async ({ page, request }) => {
  const path = await openLinkedAccount(page, request)
  await pauseAction(page, 'sync_now')
  const syncRequests = recordRequests(page, 'POST', /\/bank-link\/sync$/)
  await openPage(page, path)

  const syncNow = page.getByRole('button', { name: 'Sync now', exact: true })
  await expectGreyedOut(syncNow, WORKER_RESULT_TIMEOUT_MS)
  await expectSentenceOnHoverAndFocus(page, syncNow)

  // The fence: no press while paused sent a request, and with the action open again the same press sends one
  expect(syncRequests).toHaveLength(0)
  await page.unroute('**/me/action-status?*')
  await page.reload()
  const openSyncNow = page.getByRole('button', { name: 'Sync now', exact: true })
  await expect(openSyncNow).not.toHaveAttribute('aria-disabled', 'true', { timeout: WORKER_RESULT_TIMEOUT_MS })
  await openSyncNow.click()
  await expect.poll(() => syncRequests.length).toBe(1)
})

test('greys out Add transaction, and no dialogue opens from a press, Enter or Space', async ({ page, request }) => {
  await signInWithAnAccount(page, request)
  await pauseAction(page, 'add_transaction')
  await openPage(page, '/transactions')

  const add = page.getByRole('button', { name: 'Add transaction', exact: true })
  await expectGreyedOut(add)
  await expectSentenceOnHoverAndFocus(page, add)
  const modal = page.getByRole('dialog', { name: 'Add transaction' })
  await expect(modal).toHaveCount(0)

  await reopenAction(page, add)
  await add.click()
  await expect(modal).toBeVisible()
})

test('greys out Import on the transactions page, and the import page never opens from a press', async ({ page, request }) => {
  await signInWithAnAccount(page, request)
  await pauseAction(page, 'import_bank_file')
  await openPage(page, '/transactions')

  const importTransactions = page.getByRole('button', { name: 'Import transactions', exact: true })
  await expectGreyedOut(importTransactions)
  await expectSentenceOnHoverAndFocus(page, importTransactions)
  await expect(page).toHaveURL(/\/transactions$/)

  await reopenAction(page, importTransactions)
  await importTransactions.click()
  await expect(page).toHaveURL(/\/settings\/imports$/)
})

test('greys out Migrate in the settings menu, and the migrate page never opens from a press', async ({ page, request }) => {
  await signInWithAnAccount(page, request)
  await pauseAction(page, 'import_migration')
  await openPage(page, '/settings')

  const migrate = page.getByRole('button', { name: 'Migrate', exact: true })
  await expectGreyedOut(migrate)
  await expectSentenceOnHoverAndFocus(page, migrate)
  await expect(page).not.toHaveURL(/\/settings\/migrate$/)

  await reopenAction(page, migrate)
  await migrate.click()
  await expect(page).toHaveURL(/\/settings\/migrate$/)
})

test('greys out Save once the email is edited, and no password dialogue opens', async ({ page, request }) => {
  await signInWithAnAccount(page, request)
  await pauseAction(page, 'change_email')
  const asked = page.waitForResponse('**/me/action-status?*')
  await openPage(page, '/settings#security')

  const card = page.locator('#security')
  await openSecurityFields(card, { password: false })
  const save = card.getByRole('button', { name: 'Save', exact: true })
  // Nothing about the limit shows before the form has an edit to save. The ask has to have been answered
  // first, or this would hold before the answer ever came
  await asked
  await nextFrame(page)
  await expect(save).not.toHaveAccessibleDescription(PAUSED_SENTENCE)
  const email = card.getByLabel('Email', { exact: true })
  const newAddress = `e2e-${crypto.randomUUID()}@example.com`
  await email.fill(newAddress)
  // A key press, since focus moved right after the click on Edit counts as the mouse's and shows no reason
  await email.press('End')

  await expectGreyedOut(save)
  // The email field and Save ease open and push Save down, so the pointer goes to where it comes to rest
  await readSettledBox(save)
  await expectSentenceOnHoverAndFocus(page, save)
  const confirm = page.getByRole('dialog', { name: "Confirm it's you" })
  await expect(confirm).toHaveCount(0)

  // The fence: Save is held off for lack of an edit too, so the edit is made again once the action is open
  await page.unroute('**/me/action-status?*')
  await page.reload()
  await openSecurityFields(card, { password: false })
  await email.fill(newAddress)
  await expect(save).not.toHaveAttribute('aria-disabled', 'true')
  await save.click()
  await expect(confirm).toBeVisible()
})

test("greys out Add transaction on an account's own page, and opens nothing from a press", async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday' })
  await logInViaApi(page, user)
  await pauseAction(page, 'add_transaction')
  await openPage(page, `/accounts/${account.id}`)

  const add = page.getByRole('button', { name: 'Add transaction', exact: true })
  await expectGreyedOut(add)
  await expectSentenceOnHoverAndFocus(page, add)
  const modal = page.getByRole('dialog', { name: 'Add transaction' })
  await expect(modal).toHaveCount(0)

  await reopenAction(page, add)
  await add.click()
  await expect(modal).toBeVisible()
})

/**
 * Opens the Add transaction modal while the page's first ask about adding is still unanswered, then answers
 * it. The button is open until then, as it is for a person who opens the modal just before a limit is
 * reached, so the answer comes in while the modal is open
 */
async function openModalThenAnswer(page: Page, answer: { open: boolean }) {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/me/action-status?*', async (route) => {
    await gate
    await route.fulfill({
      json: {
        actions: {
          add_transaction: answer.open
            ? { open: true, reason: null, reopens_at: null }
            : { open: false, reason: PAUSED_SENTENCE, reopens_at: null },
        },
      },
    })
  })
  await openPage(page, '/transactions')
  await page.getByRole('button', { name: 'Add transaction', exact: true }).click()
  const modal = page.getByRole('dialog', { name: 'Add transaction' })
  await expect(modal).toBeVisible()
  const answered = page.waitForResponse('**/me/action-status?*')
  release()
  await answered
  return modal
}

test('holds the open Add transaction modal when the limit comes in, for the button, the click and Alt+Enter', async ({ page, request }) => {
  await signInWithAnAccount(page, request)
  const modal = await openModalThenAnswer(page, { open: false })
  const submit = modal.getByRole('button', { name: 'Add transaction', exact: true })

  // An empty form is what a press would refuse and mark, so a press the pause holds off leaves every field unmarked
  await expectGreyedOut(submit)
  await submit.click({ force: true })
  await page.keyboard.press('Alt+Enter')
  await nextFrame(page)
  await expect(modal.getByRole('combobox', { name: 'Account' })).not.toHaveAttribute('aria-invalid', 'true')
})

test('lets the open Add transaction modal refuse an empty form when adding is open', async ({ page, request }) => {
  // The fence for the test above: with the same flow and the answer open, the same press is refused for the
  // empty form and marks its field, so the press was reached and only the pause held it off
  await signInWithAnAccount(page, request)
  const modal = await openModalThenAnswer(page, { open: true })

  await expect(modal.getByRole('button', { name: 'Add transaction', exact: true })).not.toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Alt+Enter')
  await expect(modal.getByRole('combobox', { name: 'Account' })).toHaveAttribute('aria-invalid', 'true')
})

test('asks again whether adding is open once a transaction has been added', async ({ page, request }) => {
  await signInWithAnAccount(page, request)
  // The first cache check of a fresh sign-in sets off its own asks, so those have landed before any are counted
  await openPageAfterFirstCacheCheck(page, '/transactions')
  const modal = await openModal(page, ['Add transaction'], 'Add transaction')
  const asks: string[] = []
  page.on('request', (sent) => {
    if (new URL(sent.url()).pathname.endsWith('/me/action-status')) asks.push(sent.url())
  })

  await chooseByKeys(page, modal, 'Alt+KeyA', 'Everyday', 'Everyday')
  await chooseByKeys(page, modal, 'Alt+KeyM', 'Unknown', 'Unknown')
  await chooseByKeys(page, modal, 'Alt+KeyC', 'Groc', 'Groceries')
  await page.keyboard.press('Alt+KeyP')
  await page.keyboard.type('3')
  const askedBefore = asks.length

  const saved = page.waitForResponse(
    (response) => new URL(response.url()).pathname.endsWith('/transactions') && response.request().method() === 'POST',
  )
  await page.keyboard.press('Alt+Enter')
  expect((await saved).status()).toBe(201)

  // The last room a limit allows may have just gone, so the page asks again without waiting for a visit
  await expect.poll(() => asks.length).toBeGreaterThan(askedBefore)
})

test("shows an archived account's own reason before a pause on adding", async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday' })
  const archived = await request.patch(`${API_BASE_URL}/accounts/${account.id}`, { headers: asUser(user), data: { is_archived: true } })
  expect(archived.status()).toBe(200)
  await logInViaApi(page, user)
  await page.route('**/me/action-status?*', (route) => {
    const asked = new URL(route.request().url()).searchParams.getAll('action')
    const closed = { open: false, reason: PAUSED_SENTENCE, reopens_at: null }
    return route.fulfill({ json: { actions: Object.fromEntries(asked.map((action) => [action, closed])) } })
  })
  const answered = page.waitForResponse('**/me/action-status?*')
  await openPage(page, `/accounts/${account.id}`)
  await answered

  // The button is held and says what holds the account, never the pause that holds every account
  const add = page.getByRole('button', { name: 'Add transaction', exact: true })
  await expect(add).toHaveAttribute('aria-disabled', 'true')
  await expect(add).toHaveAccessibleDescription('Archived accounts are read-only')
})

test.describe('on a touch screen', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } })

  test('shows the Sync now sentence on a tap and sends nothing', NEEDS_BANK_SYNC, async ({ page, request }) => {
    const path = await openLinkedAccount(page, request)
    await pauseAction(page, 'sync_now')
    const syncRequests = recordRequests(page, 'POST', /\/bank-link\/sync$/)
    await openPage(page, path)

    const syncNow = page.getByRole('button', { name: 'Sync now', exact: true })
    await expect(syncNow).toHaveAttribute('aria-disabled', 'true', { timeout: WORKER_RESULT_TIMEOUT_MS })
    // Forced, since a control held off with aria-disabled is not enabled to Playwright, though a finger reaches it
    await syncNow.tap({ force: true })
    await expect(page.getByTestId(TOOLTIP).filter({ hasText: PAUSED_SENTENCE })).toHaveCSS('opacity', '1')
    expect(syncRequests).toHaveLength(0)
  })

  test('shows the Add transaction sentence on a tap and opens nothing', async ({ page, request }) => {
    await signInWithAnAccount(page, request)
    await pauseAction(page, 'add_transaction')
    await openPage(page, '/transactions')

    const add = page.getByRole('button', { name: 'Add transaction', exact: true })
    await expectGreyedOut(add)
    await add.tap({ force: true })
    await expect(page.getByTestId(TOOLTIP).filter({ hasText: PAUSED_SENTENCE })).toHaveCSS('opacity', '1')
    await expect(page.getByRole('dialog', { name: 'Add transaction' })).toHaveCount(0)
  })
})
