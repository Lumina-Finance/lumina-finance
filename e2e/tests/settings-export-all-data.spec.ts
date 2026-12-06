import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

import { createAccount, createTransaction, signUpUser, todayInTestTimezone } from '../support/api'
import { logInViaApi, openPage, typeDate, waitPastExit } from '../support/app'

// Runs on desktop only: it sets the 1280px and 390px widths it checks itself

// The archive's contents are the backend's tests. These cover the Export all data item in the settings menus
// and the dialogue it opens. The dialogue starts on Export all, with the dates locked, and unticking it lets a range be chosen

const EXPORT_BUTTON = { name: 'Export all data', exact: true } as const
const DIALOGUE_NAME = { name: 'Export all data', exact: true } as const
const EXPORT_ALL = { name: 'Export all', exact: true } as const

/** Whether a request is the download itself, not the read of the days its dates are locked to */
const isExportRequest = (url: string) => new URL(url).pathname.endsWith('/me/export')

/** Empties one of the dialogue's two date fields. A profile with no dated data starts them at its sign-up day and today */
async function clearDate(page: Page, label: 'From' | 'To') {
  const field = page.getByRole('group', { name: label, exact: true })
  for (const part of ['Year', 'Month', 'Day']) await field.getByRole('textbox', { name: part, exact: true }).fill('')
}

/** Opens the dialogue from the settings sidebar, or from the compact menu on a phone */
async function openExportDialogue(page: Page) {
  const menuToggle = page.locator('[aria-controls="settings-mobile-section-menu"]')
  const menu = page.locator('#settings-mobile-section-menu')
  if (await menuToggle.isVisible()) {
    if (!(await menu.isVisible())) await menuToggle.click()
    await menu.getByRole('button', EXPORT_BUTTON).click()
  } else {
    await page.getByRole('button', EXPORT_BUTTON).click()
  }
  const dialogue = page.getByRole('dialog', DIALOGUE_NAME)
  await expect(dialogue).toBeVisible()
  return dialogue
}

test('saves the archive of everything the user owns, named for the day', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)

  // All time is what the dialogue starts on, so the dates are there but locked
  await expect(dialogue.getByRole('checkbox', EXPORT_ALL)).toBeChecked()
  for (const end of ['From', 'To']) {
    const field = page.getByRole('group', { name: end, exact: true })
    for (const part of ['Year', 'Month', 'Day']) {
      await expect(field.getByRole('textbox', { name: part, exact: true })).toBeDisabled()
    }
  }

  const downloadStarted = page.waitForEvent('download')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  const download = await downloadStarted

  expect(download.suggestedFilename()).toBe(`lumina-finance-export-${todayInTestTimezone()}.zip`)

  // Every ZIP file opens with these two letters, so a saved error page or an empty file fails here
  const saved = await readFile((await download.path())!)
  expect(saved.subarray(0, 2).toString('latin1')).toBe('PK')
  await expect(dialogue).toBeHidden()
})

test('says why the dates are locked under the pointer and on keyboard focus, until Export all is unticked', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)
  const reason = '"Export all" covers all your data. Please untick "Export all" to choose your own dates.'
  // Both dates share one tooltip for the reason, opaque while it shows
  const tooltips = page.getByTestId('disabled-reason-tooltip').filter({ hasText: reason })
  const shownCount = () => tooltips.evaluateAll((nodes) => nodes.filter((node) => getComputedStyle(node).opacity === '1').length)
  const from = dialogue.getByRole('group', { name: 'From', exact: true })
  // How far the reason on show runs into the dates and their labels. The reason explains both dates, so both
  // must stay readable beside it
  const dates = from.locator('xpath=ancestor::div[contains(@class, "grid")][1]')
  // The reason names Export all, so it must leave the tickbox and its label in view too
  const exportAll = dialogue.getByText(EXPORT_ALL.name, { exact: true })
  const overlapWith = async (target: typeof dates) => {
    const box = (await target.boundingBox())!
    return tooltips.evaluateAll((nodes, edges) => {
      const shown = nodes.find((node) => getComputedStyle(node).opacity === '1')
      const panel = shown?.firstElementChild?.getBoundingClientRect()
      if (!panel) return null
      const wide = Math.min(panel.right, edges.x + edges.width) - Math.max(panel.left, edges.x)
      const tall = Math.min(panel.bottom, edges.y + edges.height) - Math.max(panel.top, edges.y)
      return wide > 0 && tall > 0 ? wide * tall : 0
    }, box)
  }
  const overlapWithDates = () => overlapWith(dates)
  await expect(dialogue.getByRole('checkbox', EXPORT_ALL)).toBeChecked()
  await expect(from).toHaveAttribute('aria-disabled', 'true')
  await expect(from).toHaveAccessibleDescription(reason)
  expect(await shownCount()).toBe(0)

  // The locked dates fade whole, their labels too
  const fromLabel = dialogue.locator('label[for="export-range-from"]')
  await expect(fromLabel).toHaveCSS('opacity', '0.6')

  // A locked date does nothing when pressed, so the pointer leaves its border at rest and the reason is its only answer
  const border = () => from.evaluate((node) => getComputedStyle(node).borderTopColor)
  const restBorder = await border()
  await from.hover()
  await expect.poll(shownCount).toBe(1)
  await expect.poll(overlapWithDates).toBe(0)
  expect(await border()).toBe(restBorder)
  await page.mouse.move(0, 0)
  await expect.poll(shownCount).toBe(0)

  // A press shows the reason too, and leaves the date unfocused, since nothing in it can change
  await from.click({ force: true })
  await expect.poll(shownCount).toBe(1)
  await expect(from).not.toBeFocused()
  // A press elsewhere in the dialogue puts the reason away
  await dialogue.getByRole('heading', DIALOGUE_NAME).click()
  await expect.poll(shownCount).toBe(0)

  // The locked dates stay in the keyboard order, so the keyboard reaches the reason too
  await dialogue.getByRole('checkbox', EXPORT_ALL).focus()
  await page.keyboard.press('Shift+Tab')
  await expect.poll(shownCount).toBe(1)
  // Both dates share one reason, so moving from To to From moves its one tooltip, never fading in a second copy
  const mostReasonsInView = page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let most = 0
        const started = performance.now()
        const sample = () => {
          const inView = [...document.querySelectorAll('[data-testid="disabled-reason-tooltip"]')].filter(
            (node) => getComputedStyle(node).opacity !== '0',
          ).length
          most = Math.max(most, inView)
          if (performance.now() - started < 500) requestAnimationFrame(sample)
          else resolve(most)
        }
        requestAnimationFrame(sample)
      }),
  )
  await page.keyboard.press('Shift+Tab')
  await expect(from).toBeFocused()
  expect(await mostReasonsInView).toBe(1)
  await expect.poll(shownCount).toBe(1)
  await expect.poll(overlapWithDates).toBe(0)

  // With the pointer resting on To, the keyboard reaching From moves the reason to From, so it never names a
  // date other than the one focused
  const to = dialogue.getByRole('group', { name: 'To', exact: true })
  const panelRight = () =>
    tooltips.evaluateAll((nodes) => {
      const shown = nodes.find((node) => getComputedStyle(node).opacity === '1')
      return shown ? shown.firstElementChild!.getBoundingClientRect().right : null
    })
  await dialogue.getByRole('heading', DIALOGUE_NAME).click()
  await expect.poll(shownCount).toBe(0)
  await to.hover()
  await expect.poll(shownCount).toBe(1)
  const toRight = (await to.boundingBox())!
  // Within a pixel, since the tooltip's width rounds to a whole pixel
  await expect.poll(async () => Math.abs(((await panelRight()) ?? Infinity) - (toRight.x + toRight.width)) <= 1).toBe(true)
  // From the dialogue's Close button, the stop before From, so no date loses focus on the way
  await dialogue.getByRole('button', { name: 'Close', exact: true }).focus()
  await page.keyboard.press('Tab')
  await expect(from).toBeFocused()
  // From's reason may run a little past From's right edge where the dialogue's edge holds it in, but never to To's
  await expect.poll(async () => ((await panelRight()) ?? Infinity) < toRight.x + toRight.width / 2).toBe(true)
  await page.mouse.move(0, 0)

  // Only the date's contents fade, so its focus border shows at full strength, and alone, with no outline
  await expect(from).toHaveCSS('opacity', '1')
  await expect(from).toHaveCSS('outline-style', 'none')
  const focusRing = await from.evaluate((node) => {
    const probe = document.createElement('span')
    probe.style.color = 'var(--app-focus-ring)'
    node.appendChild(probe)
    const colour = getComputedStyle(probe).color
    probe.remove()
    return colour
  })
  await expect(from).toHaveCSS('border-top-color', focusRing)

  // On a phone the dates stand one above the other, and From's reason still leaves To readable
  await dialogue.getByRole('heading', DIALOGUE_NAME).click()
  await expect.poll(shownCount).toBe(0)
  await page.setViewportSize({ width: 390, height: 844 })
  await from.hover()
  await expect.poll(shownCount).toBe(1)
  await expect.poll(overlapWithDates).toBe(0)
  await expect.poll(() => overlapWith(exportAll)).toBe(0)
  await page.mouse.move(0, 0)

  await dialogue.getByRole('checkbox', EXPORT_ALL).click()
  await expect(from).not.toHaveAttribute('aria-disabled')
  await expect(fromLabel).toHaveCSS('opacity', '1')
  await expect(from).not.toHaveAccessibleDescription(reason)
  await expect(from.getByRole('textbox', { name: 'Year', exact: true })).toBeEnabled()
})

for (const motion of ['no-preference', 'reduce'] as const) {
  test(`eases the dates between locked and open only after a toggle, and not at all with reduced motion: ${motion}`, async ({ page, request }) => {
    await page.emulateMedia({ reducedMotion: motion })
    const user = await signUpUser(request)
    await logInViaApi(page, user)
    await openPage(page, '/settings')
    const dialogue = await openExportDialogue(page)
    // The ease each date's year runs as it is drawn, read from the date shown now
    const ease = () =>
      dialogue.getByRole('group', { name: 'From', exact: true }).getByRole('textbox', { name: 'Year', exact: true }).evaluate((node) => getComputedStyle(node.parentElement!).animationName)
    // The labels fade with the dates, so they ease the same way
    const labelEase = () => dialogue.locator('label[for="export-range-from"]').evaluate((node) => getComputedStyle(node).animationName)
    const exportAll = dialogue.getByRole('checkbox', EXPORT_ALL)

    // The dialogue opens already locked, with no ease
    await expect(exportAll).toBeChecked()
    expect(await ease()).toBe('none')
    expect(await labelEase()).toBe('none')

    await exportAll.click()
    await expect(exportAll).not.toBeChecked()
    expect(await ease()).toBe(motion === 'reduce' ? 'none' : 'app-date-field-to-open')
    expect(await labelEase()).toBe(motion === 'reduce' ? 'none' : 'app-date-field-to-open')

    await exportAll.click()
    await expect(exportAll).toBeChecked()
    expect(await ease()).toBe(motion === 'reduce' ? 'none' : 'app-date-field-to-locked')
    expect(await labelEase()).toBe(motion === 'reduce' ? 'none' : 'app-date-field-to-locked')
  })
}

test('locks the dates at the first and last day of the user\'s data, and unlocks them from there', async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday' })
  await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -4250, date: '2023-05-02' })
  await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -1800, date: '2024-11-20' })
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)

  const from = page.getByRole('group', { name: 'From', exact: true })
  const to = page.getByRole('group', { name: 'To', exact: true })
  const value = (group: typeof from, part: string) => group.getByRole('textbox', { name: part, exact: true })
  await expect(value(from, 'Year')).toHaveValue('2023')
  await expect(value(from, 'Month')).toHaveValue('05')
  await expect(value(from, 'Day')).toHaveValue('02')
  await expect(value(to, 'Year')).toHaveValue('2024')
  await expect(value(to, 'Month')).toHaveValue('11')
  await expect(value(to, 'Day')).toHaveValue('20')
  await expect(value(from, 'Year')).toBeDisabled()

  // Unticked, the same days stay and can be edited, so a range narrows from the whole
  await dialogue.getByRole('checkbox', EXPORT_ALL).uncheck()
  await expect(value(from, 'Year')).toBeEnabled()
  await expect(value(to, 'Year')).toHaveValue('2024')
  await typeDate(page, 'From', '2024-01-01')

  const requested = page.waitForRequest((sent) => isExportRequest(sent.url()))
  const downloadStarted = page.waitForEvent('download')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  const url = new URL((await requested).url())
  const download = await downloadStarted

  expect(url.searchParams.get('from_date')).toBe('2024-01-01')
  expect(url.searchParams.get('to_date')).toBe('2024-11-20')
  expect(download.suggestedFilename()).toBe('lumina-finance-export-2024-01-01-to-2024-11-20.zip')
})

test('exports only the range the user chose, and names the file for it', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)

  await dialogue.getByRole('checkbox', EXPORT_ALL).uncheck()
  await typeDate(page, 'From', '2024-01-01')
  await typeDate(page, 'To', '2024-12-31')

  const requested = page.waitForRequest((sent) => isExportRequest(sent.url()))
  const downloadStarted = page.waitForEvent('download')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  const url = new URL((await requested).url())
  const download = await downloadStarted

  expect(url.searchParams.get('from_date')).toBe('2024-01-01')
  expect(url.searchParams.get('to_date')).toBe('2024-12-31')
  expect(download.suggestedFilename()).toBe('lumina-finance-export-2024-01-01-to-2024-12-31.zip')
  await expect(dialogue).toBeHidden()
})

test('exports from a start with no end when the end is left empty', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)

  await dialogue.getByRole('checkbox', EXPORT_ALL).uncheck()
  await typeDate(page, 'From', '2024-01-01')
  await clearDate(page, 'To')

  const requested = page.waitForRequest((sent) => isExportRequest(sent.url()))
  const downloadStarted = page.waitForEvent('download')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  const url = new URL((await requested).url())
  const download = await downloadStarted

  expect(url.searchParams.get('from_date')).toBe('2024-01-01')
  expect(url.searchParams.has('to_date')).toBe(false)
  expect(download.suggestedFilename()).toBe('lumina-finance-export-from-2024-01-01.zip')
})

test('holds the export while an end date is begun and not finished, and runs once it is whole or cleared', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)
  let requests = 0
  page.on('request', (sent) => {
    if (isExportRequest(sent.url())) requests += 1
  })

  await dialogue.getByRole('checkbox', EXPORT_ALL).uncheck()
  await typeDate(page, 'From', '2024-01-01')
  const to = page.getByRole('group', { name: 'To', exact: true })
  await clearDate(page, 'To')
  await to.getByRole('textbox', { name: 'Year', exact: true }).fill('2024')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()

  await expect(dialogue.getByRole('alert').filter({ hasText: 'Enter the whole date, or clear it' })).toBeVisible()
  expect(requests).toBe(0)

  // Finishing the date lets the export run
  await to.getByRole('textbox', { name: 'Month', exact: true }).fill('12')
  await to.getByRole('textbox', { name: 'Day', exact: true }).fill('31')
  const downloadStarted = page.waitForEvent('download')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  expect((await downloadStarted).suggestedFilename()).toBe('lumina-finance-export-2024-01-01-to-2024-12-31.zip')
})

test('holds the export while a start date is begun and not finished, and when the start falls after the end', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)
  let requests = 0
  page.on('request', (sent) => {
    if (isExportRequest(sent.url())) requests += 1
  })

  await dialogue.getByRole('checkbox', EXPORT_ALL).uncheck()
  await clearDate(page, 'From')
  await page.getByRole('group', { name: 'From', exact: true }).getByRole('textbox', { name: 'Year', exact: true }).fill('2024')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  await expect(dialogue.getByRole('alert').filter({ hasText: 'Enter the whole date, or clear it' })).toBeVisible()

  // Whole dates in the wrong order are held too
  await typeDate(page, 'From', '2024-12-31')
  await typeDate(page, 'To', '2024-01-01')
  await expect(dialogue.getByRole('alert').filter({ hasText: 'Must be on or before the end date' })).toBeVisible()
  // The crossed dates already show their message, so the press itself has to be seen sending nothing
  const sent = page.waitForRequest((candidate) => isExportRequest(candidate.url()), { timeout: 3_000 }).then(
    () => true,
    () => false,
  )
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  expect(await sent).toBe(false)
  expect(requests).toBe(0)
})

test('forgets a date begun and not finished when Export all is ticked again', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)

  // A profile with no dated data yet shows the days since it began. On sign-up day both ends are today
  const [year, month, day] = todayInTestTimezone().split('-')
  for (const label of ['From', 'To'] as const) {
    const field = page.getByRole('group', { name: label, exact: true })
    await expect(field.getByRole('textbox', { name: 'Year', exact: true })).toHaveValue(year)
    await expect(field.getByRole('textbox', { name: 'Month', exact: true })).toHaveValue(month)
    await expect(field.getByRole('textbox', { name: 'Day', exact: true })).toHaveValue(day)
  }

  await dialogue.getByRole('checkbox', EXPORT_ALL).uncheck()
  // Clearing the day leaves the start date begun and not finished
  await page.getByRole('group', { name: 'From', exact: true }).getByRole('textbox', { name: 'Day', exact: true }).fill('')
  await dialogue.getByRole('checkbox', EXPORT_ALL).check()
  await dialogue.getByRole('checkbox', EXPORT_ALL).uncheck()
  await expect(page.getByRole('group', { name: 'From', exact: true }).getByRole('textbox', { name: 'Year', exact: true })).toHaveValue('')

  // The date begun was forgotten, so nothing is left unfinished and Export runs with no start, ending today
  const requested = page.waitForRequest((sent) => isExportRequest(sent.url()))
  const downloadStarted = page.waitForEvent('download')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  const url = new URL((await requested).url())
  expect(url.searchParams.has('from_date')).toBe(false)
  expect(url.searchParams.get('to_date')).toBe(todayInTestTimezone())
  expect((await downloadStarted).suggestedFilename()).toBe(`lumina-finance-export-until-${todayInTestTimezone()}.zip`)
})

/** The Year box of one of the dialogue's two date fields */
const yearOf = (page: Page, label: 'From' | 'To') =>
  page.getByRole('group', { name: label, exact: true }).getByRole('textbox', { name: 'Year', exact: true })

/** Opens and closes the dialogue once, so the days it read are left behind in the cache */
async function openAndCloseOnce(page: Page, firstYear: string) {
  const dialogue = await openExportDialogue(page)
  await expect(yearOf(page, 'From')).toHaveValue(firstYear)
  await dialogue.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(dialogue).toBeHidden()
}

test('shows nothing from an earlier opening while the new days are on their way, and then the new days', async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday' })
  await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -4250, date: '2023-05-02' })
  await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -1800, date: '2024-11-20' })
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  await openAndCloseOnce(page, '2023')
  await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -900, date: '2026-06-01' })
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/me/export/days', async (route) => {
    await held
    await route.continue()
  })

  const dialogue = await openExportDialogue(page)

  // The days of the earlier opening are not shown, and unticking does not start the dates from them
  await expect(yearOf(page, 'From')).toHaveValue('')
  await expect(yearOf(page, 'To')).toHaveValue('')
  await dialogue.getByRole('checkbox', EXPORT_ALL).uncheck()
  await expect(yearOf(page, 'To')).toHaveValue('')
  await dialogue.getByRole('checkbox', EXPORT_ALL).check()
  release()
  await expect(yearOf(page, 'From')).toHaveValue('2023')
  await expect(yearOf(page, 'To')).toHaveValue('2026')
})

test('shows nothing from an earlier opening when reading the new days fails', async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday' })
  await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -4250, date: '2023-05-02' })
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  await openAndCloseOnce(page, '2023')
  let answers = 0
  await page.route('**/me/export/days', (route) => {
    answers += 1
    return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ detail: 'Something went wrong' }) })
  })

  const dialogue = await openExportDialogue(page)
  // The read is tried again once before it gives up
  await expect.poll(() => answers, { timeout: 15_000 }).toBeGreaterThanOrEqual(2)
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))

  await expect(yearOf(page, 'From')).toHaveValue('')
  await dialogue.getByRole('checkbox', EXPORT_ALL).uncheck()
  await expect(yearOf(page, 'From')).toHaveValue('')

  // Where the days cannot be read, Export all still exports everything, with no range asked for
  await dialogue.getByRole('checkbox', EXPORT_ALL).check()
  const requested = page.waitForRequest((sent) => isExportRequest(sent.url()))
  const downloadStarted = page.waitForEvent('download')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  const url = new URL((await requested).url())
  expect(url.searchParams.has('from_date')).toBe(false)
  expect(url.searchParams.has('to_date')).toBe(false)
  expect((await downloadStarted).suggestedFilename()).toBe(`lumina-finance-export-${todayInTestTimezone()}.zip`)
})

test('exports everything while the days its dates are locked to are still being read', async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday' })
  await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -4250, date: '2023-05-02' })
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/me/export/days', async (route) => {
    await held
    await route.continue()
  })

  const dialogue = await openExportDialogue(page)
  await expect(yearOf(page, 'From')).toHaveValue('')
  const requested = page.waitForRequest((sent) => isExportRequest(sent.url()))
  const downloadStarted = page.waitForEvent('download')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  const url = new URL((await requested).url())
  expect(url.searchParams.has('from_date')).toBe(false)
  expect(url.searchParams.has('to_date')).toBe(false)
  expect((await downloadStarted).suggestedFilename()).toBe(`lumina-finance-export-${todayInTestTimezone()}.zip`)
  release()
})

test('opens ticked and locked every time, with no range left over from an earlier opening', async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday' })
  await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -4250, date: '2023-05-02' })
  await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -1800, date: '2024-11-20' })
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const first = await openExportDialogue(page)
  await expect(yearOf(page, 'From')).toHaveValue('2023')
  await first.getByRole('checkbox', EXPORT_ALL).uncheck()
  await typeDate(page, 'From', '2024-01-01')
  await first.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(first).toBeHidden()

  const dialogue = await openExportDialogue(page)

  // The range typed before is gone, so the dates are the days again and locked
  await expect(dialogue.getByRole('checkbox', EXPORT_ALL)).toBeChecked()
  await expect(yearOf(page, 'From')).toHaveValue('2023')
  await expect(yearOf(page, 'From')).toBeDisabled()

  // The user has dated rows, and all time is still asked for with no range, not with the days it shows
  const requested = page.waitForRequest((sent) => isExportRequest(sent.url()))
  const downloadStarted = page.waitForEvent('download')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  const url = new URL((await requested).url())
  expect(url.searchParams.has('from_date')).toBe(false)
  expect(url.searchParams.has('to_date')).toBe(false)
  expect((await downloadStarted).suggestedFilename()).toBe(`lumina-finance-export-${todayInTestTimezone()}.zip`)
})

test('exports all time when Export all is ticked again after a whole range was typed', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)

  await dialogue.getByRole('checkbox', EXPORT_ALL).uncheck()
  await typeDate(page, 'From', '2024-01-01')
  await typeDate(page, 'To', '2024-12-31')
  await dialogue.getByRole('checkbox', EXPORT_ALL).check()

  const requested = page.waitForRequest((sent) => isExportRequest(sent.url()))
  const downloadStarted = page.waitForEvent('download')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  const url = new URL((await requested).url())
  expect(url.searchParams.has('from_date')).toBe(false)
  expect(url.searchParams.has('to_date')).toBe(false)
  expect((await downloadStarted).suggestedFilename()).toBe(`lumina-finance-export-${todayInTestTimezone()}.zip`)
})

test('keeps the dialogue open with the server\'s reason when the range is too large, and lets the range change', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)
  let downloads = 0
  page.on('download', () => (downloads += 1))

  const reason = 'This export is too large, so please choose an end date of Jun 14, 2014 or earlier, or a shorter range'
  await page.route('**/me/export*', (route) =>
    route.fulfill({
      status: 422,
      contentType: 'application/json',
      body: JSON.stringify({ detail: reason, export_too_large: { latest_end: '2014-06-14' } }),
    }),
  )
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()

  await expect(dialogue.getByText(`Nothing was downloaded: ${reason[0].toLowerCase()}${reason.slice(1)}`, { exact: true })).toBeVisible()
  expect(downloads).toBe(0)
  await expect(dialogue.getByRole('button', { name: 'Export', exact: true })).toBeEnabled()

  // The range can be shortened and tried again
  await page.unroute('**/me/export*')
  await dialogue.getByRole('checkbox', EXPORT_ALL).uncheck()
  // Unticking changes no date, and the reason says which date to change, so it stays while the dates are typed.
  // A message on its way out is still visible at the first look, so it is read once its exit would have ended
  await waitPastExit(page)
  await expect(dialogue.getByText('Nothing was downloaded', { exact: false })).toBeVisible()
  await typeDate(page, 'From', '2014-01-01')
  // The reason belonged to the range before it was changed, so it goes
  await expect(dialogue.getByText('Nothing was downloaded', { exact: false })).toHaveCount(0)
  await typeDate(page, 'To', '2014-06-14')
  const downloadStarted = page.waitForEvent('download')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  expect((await downloadStarted).suggestedFilename()).toBe('lumina-finance-export-2014-01-01-to-2014-06-14.zip')
})

for (const typed of [
  { name: 'both ends', dates: [['From', '2024-01-01'], ['To', '2024-03-31']] },
  { name: 'only the start', dates: [['From', '2024-01-01']] },
] as const) {
  test(`drops the reason given for all time when unticking brings back dates typed earlier, with ${typed.name} typed`, async ({ page, request }) => {
    const user = await signUpUser(request)
    await logInViaApi(page, user)
    await openPage(page, '/settings')
    const dialogue = await openExportDialogue(page)

    await dialogue.getByRole('checkbox', EXPORT_ALL).uncheck()
    for (const [end, date] of typed.dates) await typeDate(page, end, date)
    await dialogue.getByRole('checkbox', EXPORT_ALL).check()
    await page.route('**/me/export*', (route) =>
      route.fulfill({
        status: 422,
        contentType: 'application/json',
        body: JSON.stringify({ detail: 'This export is too large, so please choose a shorter range', export_too_large: { latest_end: null } }),
      }),
    )
    await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
    await expect(dialogue.getByText('Nothing was downloaded', { exact: false })).toBeVisible()

    // The dates come back as typed, a range the refusal was not about
    await dialogue.getByRole('checkbox', EXPORT_ALL).uncheck()
    await expect(yearOf(page, 'From')).toHaveValue('2024')
    await expect(dialogue.getByText('Nothing was downloaded', { exact: false })).toHaveCount(0)
  })
}

test('says nothing was downloaded when the export fails, and Export works again', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)
  let downloads = 0
  page.on('download', () => (downloads += 1))

  await page.route('**/me/export*', (route) => route.fulfill({ status: 500, body: 'boom' }))
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()

  await expect(
    dialogue.getByText('Oops, something went wrong and nothing was downloaded. Please try again.', { exact: true }),
  ).toBeVisible()
  expect(downloads).toBe(0)
  await expect(dialogue.getByRole('button', { name: 'Export', exact: true })).toBeEnabled()
})

test('sits under Migrate in the settings sidebar, at its width', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')

  const migrateBox = (await page.getByRole('button', { name: 'Migrate', exact: true }).boundingBox())!
  const exportButton = page.getByRole('button', EXPORT_BUTTON)
  const exportBox = (await exportButton.boundingBox())!
  expect(exportBox.y).toBeGreaterThan(migrateBox.y + migrateBox.height - 1)
  expect(exportBox.x).toBe(migrateBox.x)
  expect(exportBox.width).toBe(migrateBox.width)
})

// The compact menu unmounts its items when it closes, so the page has to own the dialogue and the download
test('opens the dialogue from the compact settings menu and finishes the download', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')

  let releaseExport = () => {}
  const held = new Promise<void>((resolve) => (releaseExport = resolve))
  await page.route('**/me/export', async (route) => {
    await held
    await route.continue()
  })

  const menuToggle = page.locator('[aria-controls="settings-mobile-section-menu"]')
  await menuToggle.click()
  const menu = page.locator('#settings-mobile-section-menu')
  const migrateBox = (await menu.getByRole('button', { name: 'Migrate', exact: true }).boundingBox())!
  const exportButton = menu.getByRole('button', EXPORT_BUTTON)
  expect((await exportButton.boundingBox())!.y).toBeGreaterThan(migrateBox.y + migrateBox.height - 1)

  await exportButton.click()
  const dialogue = page.getByRole('dialog', DIALOGUE_NAME)
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()

  // The dialogue turns into the export's progress. A press anywhere outside the menu closes it, a press in
  // the progress included, and the closed menu unmounts the button that opened the dialogue
  const progress = page.getByRole('dialog', { name: 'Exporting your data' })
  await expect(progress.getByRole('progressbar', { name: 'Export' })).toBeVisible()
  await progress.getByRole('heading', { name: 'Exporting your data' }).click()
  await expect(menu).toBeHidden()

  const downloadStarted = page.waitForEvent('download')
  releaseExport()
  const download = await downloadStarted
  expect(download.suggestedFilename()).toBe(`lumina-finance-export-${todayInTestTimezone()}.zip`)
  await expect(progress).toBeHidden()
})

// A refusal the server gave no words for says what the shared wording says, not what the transactions export says
test('names a refused export in the shared words', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)

  await page.route('**/me/export*', (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }))
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()

  await expect(
    dialogue.getByText('Nothing was downloaded: the request was refused. Please refresh the page and try again.', { exact: true }),
  ).toBeVisible()
})
