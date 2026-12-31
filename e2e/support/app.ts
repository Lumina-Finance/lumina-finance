/**
 * Driving the parts of the app a spec passes through on its way to the behaviour it tests.
 */

import {
  expect,
  type APIRequestContext,
  type CDPSession,
  type Locator,
  type Page,
  type Request,
  type Response,
} from '@playwright/test'

import { asUser, TEST_PASSWORD, todayInTestTimezone, type TestUser } from './api'
import { waitForConfirmationLink } from './mail'
import { API_BASE_URL, BASE_URL } from './target'
import { nextTotp } from './totp'

// The app's own two breakpoints. Above the first the navigation is a sidebar and below it a
// menu behind a button. Above the second the list toolbars show their controls inline, and
// below it a reduced set that opens filtering in a sheet
const NAVIGATION_BREAKPOINT_PX = 1050
const TOOLBAR_BREAKPOINT_PX = 750

// Where the import page puts its setup panel beside the steps rather than above them, and where
// the panel collapses by itself once a file is accepted
const IMPORT_SIDE_BY_SIDE_BREAKPOINT_PX = 1280

/** Adds a virtual authenticator that answers the browser's passkey prompts, so they run for real */
export async function addPasskeyAuthenticator(page: Page): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
  })
  return cdp
}

/**
 * Registers a passkey for a user over the API, answering the browser's prompt with the virtual authenticator.
 *
 * @param page - Page whose virtual authenticator answers the prompt
 * @param cdp - The session `addPasskeyAuthenticator` returned for that page
 * @param request - Playwright request context
 * @param user - User to register the passkey for, stepping up with their password
 * @param name - Name the passkey is saved under
 */
export async function registerPasskeyOverApi(
  page: Page,
  cdp: CDPSession,
  request: APIRequestContext,
  user: TestUser,
  name: string,
): Promise<void> {
  const headers = asUser(user)
  const registerOptions = await request.post(`${API_BASE_URL}/auth/passkeys/register/options`, {
    headers,
    data: { step_up: { password: user.password } },
  })
  const created = await runNativeCeremony(page, cdp, 'create', await registerOptions.text())
  const registered = await request.post(`${API_BASE_URL}/auth/passkeys/register`, {
    headers,
    data: { name, credential: created },
  })
  expect(registered.status()).toBe(201)
  expect((await request.post(`${API_BASE_URL}/auth/passkeys/register/confirm`, { headers })).status()).toBe(204)
}

/**
 * Runs the native passkey page's prompt with the server's options and returns the credential it sends
 * the app. Chrome won't open a luminafinance:// address, so the page's request to go there is read instead
 *
 * @param page - Page whose virtual authenticator answers the prompt
 * @param cdp - The session `addPasskeyAuthenticator` returned for that page
 * @param ceremony - `create` to register a passkey, `get` to sign in with one
 * @param options - The server's options for the ceremony, as the response text
 */
export async function runNativeCeremony(page: Page, cdp: CDPSession, ceremony: 'create' | 'get', options: string) {
  const callback = new Promise<URL>((resolve) => {
    const listener = ({ url }: { url: string }) => {
      if (!url.startsWith('luminafinance:')) return
      cdp.off('Page.frameRequestedNavigation', listener)
      resolve(new URL(url))
    }
    cdp.on('Page.frameRequestedNavigation', listener)
  })
  // Each sheet opens the page afresh, where a change of fragment alone wouldn't load it again
  await page.goto('about:blank')
  await page.goto(`/native/passkey#${new URLSearchParams({ ceremony, options })}`)
  const credential = (await callback).searchParams.get('credential')
  expect(credential).toBeTruthy()
  return JSON.parse(credential ?? '') as unknown
}

/**
 * Whether the page is at least this wide, as the app's own media queries see it.
 *
 * Asked of the page rather than worked out from the configured viewport, because a classic
 * scrollbar takes its width out of the layout viewport, so the two numbers differ by fifteen
 * on any project that draws one.
 *
 * @param page - Page to measure
 * @param widthPx - Width to compare against
 * @returns Whether the app's layout is at or above that width
 */
async function isAtLeast(page: Page, widthPx: number): Promise<boolean> {
  return page.evaluate((px) => matchMedia(`(min-width: ${px}px)`).matches, widthPx)
}

/**
 * One of the facts a dialogue or card lists as terms and their values, by its label, or by a pattern
 * for a label followed by a tooltip. The term holds the tooltip's text too
 */
export function fact(container: Locator, label: string | RegExp): Locator {
  const term = container.page().getByRole('term').filter({ hasText: typeof label === 'string' ? new RegExp(`^${label}$`) : label })
  return container.locator('dl > div').filter({ has: term }).getByRole('definition')
}

/**
 * Sign in through the login form and wait until the app leaves the login page.
 *
 * Waits for the response and route transition separately from assertions on page data
 *
 * @param page - Page to drive, at any address in the app
 * @param user - Credentials to sign in with
 */
export async function logIn(page: Page, user: TestUser): Promise<void> {
  await recordSavedCopies(page)
  await page.goto('/login')
  await page.getByLabel('Email').fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill(user.password)

  const authenticated = page.waitForResponse((response) =>
    response.url() === `${API_BASE_URL}/auth/login` && response.request().method() === 'POST')
  await page.getByRole('button', { name: 'Log in' }).click()
  expect((await authenticated).status()).toBe(200)
  // A user with an authenticator, such as one the bank helpers enrolled, answers the second-factor step
  if (user.totpSecret !== undefined) await page.getByLabel('One-time code').fill(await nextTotp(user.totpSecret))
  await page.waitForURL((url) => !url.pathname.startsWith('/login'))
  await waitForPageReady(page)
}

/**
 * Fill the sign-up form with a fresh address, press Sign up and wait for the "Check your email" view.
 *
 * The form asks for no password, and nothing is created until the emailed link is opened. Timezone
 * and base currency keep the browser's own defaults, which the config pins, so the form needs no
 * answer for either
 *
 * @param page - Page to drive, at any address in the app
 * @param email - Address to sign up, a fresh one when omitted
 * @returns The address that was submitted
 */
export async function requestSignUpThroughTheForm(
  page: Page,
  email = `e2e-${crypto.randomUUID()}@example.com`,
): Promise<string> {
  await page.goto('/signup')
  await page.getByLabel('First name').fill('Test')
  await page.getByLabel('Last name').fill('User')
  await page.getByLabel('Email').fill(email)

  // Sign up stays disabled until the currency list arrives, which Playwright waits out
  await page.getByRole('button', { name: 'Sign up', exact: true }).click()
  await expect(page.getByRole('status')).toHaveText('Check your email to finish creating your account')
  return email
}

/**
 * Sign up through the form, open the emailed link and choose a password, stopping at the
 * "Account created" step that offers a second factor.
 *
 * The session is held back until that step is finished or skipped, so the app is not open yet
 *
 * @param page - Page to drive, at any address in the app
 * @returns The address that signed up, whose password is `TEST_PASSWORD`
 */
export async function signUpThroughTheForm(page: Page): Promise<string> {
  const email = await requestSignUpThroughTheForm(page)
  await page.goto(await waitForConfirmationLink(email))
  await page.getByLabel('Password', { exact: true }).fill(TEST_PASSWORD)
  await page.getByLabel('Confirm password').fill(TEST_PASSWORD)
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByRole('heading', { name: 'Account created' })).toBeVisible()
  return email
}

/** Start a separate real browser session so its rotation cannot invalidate API fixture credentials */
export async function logInViaApi(page: Page, user: TestUser): Promise<void> {
  await recordSavedCopies(page)
  const response = await page.request.post(`${API_BASE_URL}/auth/login`, {
    data: { email: user.email, password: user.password },
  })
  expect(response.status()).toBe(200)
  let body = await response.json() as { access_token?: string; mfa_required?: boolean; mfa_token?: string }
  // A user with an authenticator, such as one the bank helpers enrolled, answers the second-factor step
  if (body.mfa_required) {
    expect(user.totpSecret, 'the sign-in asks for a second factor the user has no secret for').toBeDefined()
    const verified = await page.request.post(`${API_BASE_URL}/auth/2fa/verify`, {
      data: { mfa_token: body.mfa_token, code: await nextTotp(user.totpSecret!) },
    })
    expect(verified.status()).toBe(200)
    body = await verified.json() as { access_token?: string }
  }
  expect(body.access_token).toEqual(expect.any(String))
  const cookies = await page.context().cookies(`${API_BASE_URL}/auth/refresh`)
  // A target served over HTTPS names the cookie with the host-bound prefix, and a plain HTTP one doesn't. An
  // HTTPS target whose proxy doesn't pass the scheme on gets the bare name and fails here
  const refreshCookieName = new URL(API_BASE_URL).protocol === 'https:' ? '__Host-refresh_token' : 'refresh_token'
  expect(cookies.map((cookie) => cookie.name)).toContain(refreshCookieName)

  // The session flag makes AuthProvider exchange the real HttpOnly cookie through /auth/refresh. The
  // app then replaces it with the user's id, which a later load keeps, since the saved query cache
  // restores only under the id it was saved with
  await page.addInitScript((origin) => {
    if (location.origin === origin && localStorage.getItem('lumina:has_session') === null) {
      localStorage.setItem('lumina:has_session', '1')
    }
  }, new URL(BASE_URL).origin)
}

/**
 * Wait for a new document or an identified destination route to finish its entrance
 *
 * The app opens on its recovery screen instead when its start-up requests fail, such as a currency list
 * slower than its limit on a busy host. That screen never becomes the page, so the wait fails as soon as
 * it shows, naming it, rather than sitting out the whole test timeout
 */
export async function waitForPageReady(page: Page): Promise<void> {
  const ready = page.locator('#app-page-content[aria-busy="false"]')
  const recoveryScreen = page.getByRole('heading', { name: 'OK this was not in the plan' })
  await ready.or(recoveryScreen).first().waitFor({ state: 'visible' })
  if (await recoveryScreen.isVisible()) {
    throw new Error('The app opened on its recovery screen instead of the page, so a start-up request such as the currency list failed or ran past its limit')
  }
}

// The local storage key the app saves its query cache under, QUERY_CACHE_STORAGE_KEY in the
// frontend's src/api/cache/persistence.ts. Written out here because the suite runs as its own
// package, with none of the frontend's source beside it
export const SAVED_QUERY_CACHE_KEY = 'lumina:query-cache'

/** What a saved cache holds in plain text, the rest being ciphertext */
export type SavedCacheEntry = {
  shape: string
  userId: string
  keyNumber: number
  savedAt: number
  // When a change check last found a difference, absent until the first check of the session answers
  observedAt?: number
  nonce: string
  ciphertext: string
}

/**
 * Make every document this page loads from now on note the text the app encrypts for its saved
 * cache, under the nonce it used
 *
 * The saved cache is encrypted under a key only the page holds, so a spec cannot open it from
 * local storage. What it can do is match the nonce in the stored entry to the text the app
 * encrypted under it. That text is exactly what was stored
 */
export async function recordSavedCopies(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const state = window as unknown as { savedCopyTexts?: Record<string, string> }
    if (state.savedCopyTexts) return
    const texts: Record<string, string> = {}
    state.savedCopyTexts = texts
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle)
    crypto.subtle.encrypt = async (algorithm, key, data) => {
      const sealed = await encrypt(algorithm, key, data)
      const nonce = new Uint8Array((algorithm as AesGcmParams).iv as ArrayBuffer)
      texts[btoa(String.fromCharCode(...nonce))] = new TextDecoder().decode(data as ArrayBuffer)
      return sealed
    }
  })
}

/**
 * The saved cache this browser holds: its plain-text entry, and the text it was encrypted from when
 * this page loaded after `recordSavedCopies`, or null when nothing is saved
 */
export async function readSavedCache(page: Page): Promise<{ entry: SavedCacheEntry; text: string | undefined } | null> {
  return page.evaluate((key) => {
    const stored = localStorage.getItem(key)
    if (stored === null) return null
    const entry = JSON.parse(stored) as SavedCacheEntry
    const texts = (window as unknown as { savedCopyTexts?: Record<string, string> }).savedCopyTexts
    return { entry, text: texts?.[entry.nonce] }
  }, SAVED_QUERY_CACHE_KEY)
}

/**
 * Wait until this browser holds a saved cache entry, sealed under the account's current key number
 *
 * A sign-in route that handed the page no key would leave the app with nothing to seal a save with,
 * and no entry would ever appear
 *
 * @param page - Page that has just signed in
 * @param keyNumber - The account's current key number: 0 for a new account, and one more for each
 *   change that ended its other sessions, such as turning on two-factor
 */
export async function expectSavedCacheEntry(page: Page, keyNumber = 0): Promise<void> {
  await expect.poll(async () => (await readSavedCache(page))?.entry.keyNumber).toBe(keyNumber)
}

/**
 * Wait until the query cache the app saves in this browser holds every one of these texts
 *
 * The app saves its cache at most once a second while it runs, so a spec that needs a later reload
 * to find something already saved waits for it here rather than for a fixed time
 *
 * @param page - Page whose saved cache to read
 * @param texts - Texts the saved cache must contain, such as a record's id
 */
export async function waitForSavedCache(page: Page, texts: string[]): Promise<void> {
  await expect.poll(async () => {
    const saved = (await readSavedCache(page))?.text ?? ''
    return texts.every((text) => saved.includes(text))
  }).toBe(true)
}

/** Resolve once the page has held still for ten frames, so a smooth scroll has come to rest */
export async function waitForScrollToRest(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => {
    let last = window.scrollY
    let stillFrames = 0
    const tick = () => {
      if (window.scrollY === last) stillFrames += 1
      else stillFrames = 0
      last = window.scrollY
      if (stillFrames >= 10) resolve()
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }))
}

/**
 * Stops the browser's clock at this moment, so the day the app reads stays the day the test expects when a run
 * crosses midnight in the test timezone. Timers keep running. Motion is reduced as well, since a held clock can
 * keep an element that fades out on the page. Call it before the page opens
 *
 * @param now - The moment to stop at, for a test that counts on from it
 * @returns The day the browser is held to, as YYYY-MM-DD
 */
export async function pinToday(page: Page, now = new Date()): Promise<string> {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.clock.setFixedTime(now)
  return todayInTestTimezone(now)
}

/** Navigate to an authenticated page and wait for its actual route readiness signal */
export async function openPage(page: Page, url: string): Promise<void> {
  await page.goto(url)
  await waitForPageReady(page)
}

/**
 * Navigate to an authenticated page and wait until its first cache check has been answered and the
 * reads it set off have landed
 *
 * A browser with no saved cache record counts its first answer as a difference and fetches all the
 * app's data a second time, a list of pages from its first page. That answer can come after the page
 * is ready, so a test that counts the reads of a list, or moves the page's clock on, waits for it first
 * and only then notes what the page asks for
 */
export async function openPageAfterFirstCacheCheck(page: Page, url: string): Promise<void> {
  const requestsLanded = watchServerRequests(page)
  const checked = page.waitForResponse(`${API_BASE_URL}/me/cache-status`)
  await openPage(page, url)
  await checked
  // The reads the answer sets off are sent as the page takes it in, so the fence comes after them
  await waitForRequestsSoFar(page)
  await requestsLanded()
}

/**
 * Load every page of the transaction list, returning once it says it has reached the end.
 *
 * The list loads fifteen rows at a time, a page each time its end comes into view, and may load the
 * next one on its own while its end is still in view. A single scroll can land before the page above
 * it has grown the list and miss the next page, so each scroll waits for its page to start and finish
 * loading before the next, and a count read afterwards can't catch the list part way through a page
 *
 * @param page - Page showing the transaction list
 */
export async function loadEveryTransaction(page: Page): Promise<void> {
  const loadingMore = page.getByText(/^Loading more transactions/)
  const reachedEnd = page.getByText("You've reached the end.")
  await expect(loadingMore).toBeHidden()
  while (!(await reachedEnd.isVisible())) {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    await expect(loadingMore.or(reachedEnd)).toBeVisible()
    await expect(loadingMore).toBeHidden()
  }
}

// The save that finishes an import, of a CSV file or of a journal from another app
const IMPORT_COMMIT_PATH = /\/transactions\/import\/runs\/[^/]+(\/journal)?\/commit$/

/**
 * Starts waiting for the answer that settles a save: the summary of one that is done, or the
 * refusal of one that was refused. The 202 answers that say the save is still going don't settle it
 *
 * @param page - Page showing a staged import
 * @param isThisSave - Narrows the wait to the save's own address, and any import's by default
 * @returns The answer that settles the save, whatever its status
 */
export function waitForImportSave(page: Page, isThisSave: (url: string) => boolean = () => true): Promise<Response> {
  return page.waitForResponse((response) => IMPORT_COMMIT_PATH.test(new URL(response.url()).pathname)
    && isThisSave(response.url()) && response.status() !== 202, { timeout: 0 })
}

// The commit button of the import page and of the migrate page, where it says migration in place of import
const COMMIT_BUTTON_NAME = /^Commit (import|migration)$/

// The strip that opens the setup panel on the import page and on the migrate page
const EXPAND_SETUP_NAME = /^Expand (import|migration) setup$/

/**
 * Click Commit import, or Commit migration on the migrate page, and wait, under the test's own limit, for the save to settle.
 *
 * An import sends its requests one after another, and on a busy host they can outlast an assertion's
 * wait, so a check of the overlay timed from the click races the server. The server answers the save
 * at once and the page then asks how it is going, so this waits for the answer that carries the
 * outcome. Once that has come, the overlay has only its own fixed pauses left before it shows the outcome
 *
 * @param page - Page showing a staged import
 * @param options.via - How the button is pressed: a pointer click, Enter after focusing it, which leaves the
 * pointer where it is, or a bare click event with no pointer press, key or focus before it, as an assistive technology sends
 * @returns The answer that settles the save, whatever its status
 */
export async function commitImport(page: Page, { via = 'click' }: { via?: 'click' | 'keyboard' | 'event' } = {}): Promise<Response> {
  const commit = page.getByRole('button', { name: COMMIT_BUTTON_NAME })
  await expect(commit).toBeEnabled()
  const committed = waitForImportSave(page)
  if (via === 'keyboard') await commit.press('Enter')
  else if (via === 'event') await commit.dispatchEvent('click')
  else await commit.click()
  return committed
}

/**
 * Brings the import's setup panel back over the steps by hovering its strip, so the data source and
 * the files in it can be reached
 *
 * On desktop the panel collapses once a file is accepted and shows only while the pointer is on it,
 * so a step that touches it holds the pointer there until it is done. Waits for the collapse, so it
 * is called only with an accepted file. Below desktop the panel never collapses of itself and there
 * is nothing to do
 *
 * @param page - Page showing a staged import
 */
export async function showImportSetup(page: Page): Promise<void> {
  if (!await isAtLeast(page, IMPORT_SIDE_BY_SIDE_BREAKPOINT_PX)) return
  const strip = page.getByRole('button', { name: EXPAND_SETUP_NAME })
  await expect(strip).toBeVisible()
  // A pointer that chose the file is still, by the browser's reckoning, on the setup column it collapsed
  // under, so moving onto the strip would send no pointer-enter and the panel would stay out only while
  // something in it had focus. Moving off first makes the move onto the strip an entry
  await page.mouse.move(0, 0)
  await strip.hover()
}

// How long the setup panel's collapse and expand take, as the page has it, which a spec cannot import
export const IMPORT_SETUP_MOTION_MS = 240

/**
 * Waits on the page's own frames for longer than a collapse takes, so a panel that was going to
 * collapse has done so, which a wait for the panel to stay would not otherwise tell
 *
 * @param page - Page showing an import
 */
export async function waitPastMotion(page: Page): Promise<void> {
  await page.evaluate((motionMs) => new Promise<void>((done) => {
    const start = performance.now()
    const tick = () => (performance.now() - start >= 2 * motionMs ? done() : requestAnimationFrame(tick))
    tick()
  }), IMPORT_SETUP_MOTION_MS)
}

// The longest a dialogue or a message takes to leave the page, as the page has it. A spec cannot import it
const EXIT_MOTION_MS = 300

/**
 * Waits on the page's own frames for longer than a dialogue or a message takes to leave, so something that was
 * going to be removed has been. A look that it is still there cannot tell that. The motion library drives some
 * exits from script, so no browser animation exists to wait on
 *
 * @param page - Page showing the dialogue or message
 */
export async function waitPastExit(page: Page): Promise<void> {
  await page.evaluate((exitMs) => new Promise<void>((done) => {
    const start = performance.now()
    const tick = () => (performance.now() - start >= 2 * exitMs ? done() : requestAnimationFrame(tick))
    tick()
  }), EXIT_MOTION_MS)
}

// The title of the import page and of the migrate page. Both share the setup panel the helpers below leave
const IMPORT_PAGE_TITLE = /^(Import transactions|Migrate your data)$/

/**
 * Moves focus and the pointer out of the import's setup panel, which stays slid out over the steps
 * beside it while the pointer is on it, as it is after `showImportSetup`. On desktop it then expects
 * the panel back at its strip, so a panel that stays open fails here
 *
 * @param page - Page showing an import
 */
export async function leaveImportSetup(page: Page): Promise<void> {
  await page.getByRole('heading', { name: IMPORT_PAGE_TITLE }).click()
  if (!await isAtLeast(page, IMPORT_SIDE_BY_SIDE_BREAKPOINT_PX)) return
  await expect(page.getByRole('button', { name: EXPAND_SETUP_NAME })).toHaveAttribute('aria-expanded', 'false')
}

/**
 * Ends the editing of the import's dates, which is what makes the rest of the page take them, by
 * moving the pointer and focus off the setup panel. On desktop the panel then goes back to its strip
 * unless a date in it holds it open, so a step that touches the dates again calls `showImportSetup`
 *
 * @param page - Page showing a staged import
 */
export async function applyImportDates(page: Page): Promise<void> {
  await page.getByRole('heading', { name: IMPORT_PAGE_TITLE }).click()
}

/**
 * Types an ISO date into the date field with the given label, such as an import's or a dialogue's
 *
 * @param page - Page showing the field, with nothing else on it reachable under the same label
 * @param label - The field's label, such as Start date
 * @param iso - The date as yyyy-mm-dd
 * @returns The date field
 */
export async function typeDate(page: Page, label: string, iso: string): Promise<Locator> {
  const field = page.getByRole('group', { name: label, exact: true })
  await waitForInitialFocus(page, field)
  const [year, month, day] = iso.split('-')
  await field.getByRole('textbox', { name: 'Year', exact: true }).fill(year)
  await field.getByRole('textbox', { name: 'Month', exact: true }).fill(month)
  await field.getByRole('textbox', { name: 'Day', exact: true }).fill(day)
  return field
}

/**
 * Sign in with the password, which opens the second-factor step for a user with TOTP.
 *
 * @param page - Page to drive, at any address in the app
 * @param user - Credentials of a user who has two-factor on
 */
export async function reachTwoFactorChallenge(page: Page, user: TestUser): Promise<void> {
  await page.goto('/login')
  await page.getByLabel('Email').fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill(user.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await expect(page.getByLabel('One-time code')).toBeVisible()
}

/**
 * Watches the requests the page sends the server from now on, for a test that moves the page's clock
 * on. A read still out as the clock moves re-renders the view it lands in. That would word a time
 * anew whether or not the app keeps it current, so such a test waits for every one to land first
 *
 * @returns Waits until every request sent so far has landed
 */
export function watchServerRequests(page: Page): () => Promise<void> {
  const inFlight = new Set<Request>()
  page.on('request', (sent) => {
    if (sent.url().startsWith(API_BASE_URL)) inFlight.add(sent)
  })
  const landed = (sent: Request) => {
    inFlight.delete(sent)
  }
  page.on('requestfinished', landed)
  page.on('requestfailed', landed)
  return () => expect.poll(() => inFlight.size).toBe(0)
}

/**
 * Waits until the test has heard of every request the page sent so far, by sending one more from the
 * page and waiting for its answer. The test hears of requests in the order the page sends them, but
 * can see the screen settle before it hears of a request sent on the way there, so a test that a
 * step sent no request asserts after this
 */
export async function waitForRequestsSoFar(page: Page): Promise<void> {
  const status = await page.evaluate((url) => fetch(url).then((response) => response.status), `${API_BASE_URL}/health`)
  expect(status).toBe(200)
}

/**
 * Assert the app is showing its signed-in shell.
 *
 * The navigation is the thing that says so, and it only renders for a signed-in user past the
 * boot splash. Which half of it to read depends on the width: the sidebar carries the links
 * themselves, while the menu keeps them behind a button and mounts them only once it is open.
 *
 * @param page - Page to assert on
 */
export async function expectSignedIn(page: Page): Promise<void> {
  await waitForPageReady(page)
  const signedIn = (await isAtLeast(page, NAVIGATION_BREAKPOINT_PX))
    ? page.getByRole('link', { name: 'Accounts' })
    : page.getByRole('button', { name: 'Open navigation menu' })

  await expect(signedIn).toBeVisible()
}

/**
 * Tick or untick one value of a transaction list filter, and apply it.
 *
 * Two different control sets do this job. Above the toolbar breakpoint it is a pill that opens
 * a panel of tabs; below it a sheet whose first control is a dropdown rather than tabs, and
 * that dropdown is named by the sheet's Filters heading
 *
 * @param page - Page showing the transaction list
 * @param facet - The filter's tab, as in 'Category' or 'Accounts'
 * @param valueName - Exact name of the value to tick, or to untick when it is ticked
 * @param appliedCount - How many filters are already applied when the call starts. Below the toolbar
 *   breakpoint the sheet's button then carries that count in its name, and with none it is exactly
 *   "Filters", so an unfiltered list that wrongly showed a count would fail to find it
 */
export async function filterTransactions(
  page: Page,
  facet: 'Accounts' | 'Category',
  valueName: string,
  appliedCount = 0,
): Promise<void> {
  if (await isAtLeast(page, TOOLBAR_BREAKPOINT_PX)) {
    await page.getByRole('button', { name: 'Transaction filters' }).click()
    await page.getByRole('tab', { name: facet }).click()
    await page.getByRole('checkbox', { name: valueName, exact: true }).click()
    await page.getByRole('button', { name: 'Apply filters' }).click()
    return
  }

  // With filters applied the button's name ends in their count, read from the badge beside its label,
  // or as "Filters, 1 active" in selection mode
  const filtersButton =
    appliedCount === 0
      ? page.getByRole('button', { name: 'Filters', exact: true })
      : page.getByRole('button', { name: new RegExp(`^Filters\\s*(${appliedCount}|, ${appliedCount} active)$`) })
  await filtersButton.click()

  const sheet = page.getByRole('dialog', { name: 'Transaction filters' })
  await sheet.getByRole('combobox', { name: 'Filters', exact: true }).click()
  await sheet.getByRole('option', { name: facet }).click()
  await sheet.getByRole('checkbox', { name: valueName, exact: true }).click()
  await sheet.getByRole('button', { name: 'Apply filters' }).click()
}

/**
 * Open a modal from a toolbar button, and answer with the dialog once it has placed its opening focus.
 *
 * The authenticated route waits for currencies before becoming ready, so the opener can be
 * clicked once after the route finishes loading
 *
 * @param page - Page showing the toolbar
 * @param buttonNames - Accessible names of the button that opens the modal, one per toolbar,
 *   since the reduced toolbar below the breakpoint calls the same control something else
 * @param dialogName - Accessible name of the dialog it opens
 * @returns The dialog, to scope every query inside it
 */
export async function openModal(page: Page, buttonNames: string[], dialogName: string): Promise<Locator> {
  await waitForPageReady(page)
  const dialog = page.getByRole('dialog', { name: dialogName })

  // Only one toolbar is ever displayed, so only one of these names is in the accessibility
  // tree and the pair resolves to a single control at any width
  //
  // Anything inside an open dialog is excluded, because the transaction modal's own submit
  // button carries the same name as the toolbar button that opened it
  const outsideDialogs = page.locator(':not([role="dialog"] *)')
  const opener = buttonNames
    .map((name) => page.getByRole('button', { name, exact: true }).and(outsideDialogs))
    .reduce((all, one) => all.or(one))

  await opener.click()
  await waitForDialogFocus(dialog)

  return dialog
}

/**
 * Waits for a dialogue opened from outside it to place its opening focus.
 *
 * A dialogue moves focus onto its first field a frame after it opens, and on a busy host that frame can
 * land after the dialogue shows, taking focus from wherever the spec has moved it. Focus starts on the
 * opener outside the dialogue, so it's inside once the dialogue has placed it
 *
 * @param dialogue - The dialogue just opened
 */
export async function waitForDialogFocus(dialogue: Locator): Promise<void> {
  await expect(dialogue).toBeVisible()
  await expect.poll(() => dialogue.evaluate((node) => node.contains(document.activeElement))).toBe(true)
}

/**
 * Moves the tab to the background or brings it back, as the browser does when the user switches
 * tabs: the page's visibility changes, and the visibilitychange event it hears bubbles as the
 * browser's does
 */
export async function setTabHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((isHidden) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (isHidden ? 'hidden' : 'visible') })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => isHidden })
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
  }, hidden)
}

/**
 * Pick an option from one of the app's dropdowns.
 *
 * The dropdown is a button that opens a listbox rather than a native select, so this is two
 * clicks. The listbox renders inside the dropdown rather than at the top of the document, which
 * is why the options are found within the same scope.
 *
 * @param scope - Dialog or page holding the field
 * @param fieldName - Accessible name of the dropdown
 * @param optionName - Accessible name of the option to pick
 */
export async function chooseFromDropdown(
  scope: Locator,
  fieldName: string,
  optionName: string | RegExp,
): Promise<void> {
  await scope.getByRole('combobox', { name: fieldName }).click()
  await scope.getByRole('option', { name: optionName }).click()
}

export interface ScrollingBoxPosition {
  /** How far the box is scrolled from its top, in CSS pixels */
  top: number

  /** How much further it could scroll down, in CSS pixels */
  remaining: number

  /** The box's own bottom padding, which sits below its last content when scrolled to the end */
  paddingBottom: number

  /** The height the box shows at once */
  clientHeight: number

  /** Where the element ends, measured from the top of the box's content rather than of what it shows */
  elementBottom: number
}

/**
 * Read where the box that scrolls an element, such as a dialog's body, is scrolled to, and where the
 * element sits in it.
 *
 * @param inside - The element, which any element the box holds will do for reading the scroll alone
 * @returns The box's scroll position and the element's place in its content
 * @throws When nothing above the element scrolls
 */
export async function readScrollingBox(inside: Locator): Promise<ScrollingBoxPosition> {
  return inside.evaluate((element) => {
    let box = element.parentElement
    while (box && !['auto', 'scroll'].includes(getComputedStyle(box).overflowY)) box = box.parentElement
    if (!box) throw new Error('nothing above the element scrolls')
    return {
      top: box.scrollTop,
      remaining: box.scrollHeight - box.clientHeight - box.scrollTop,
      paddingBottom: Number.parseFloat(getComputedStyle(box).paddingBottom),
      clientHeight: box.clientHeight,
      elementBottom: element.getBoundingClientRect().bottom - box.getBoundingClientRect().top + box.scrollTop,
    }
  })
}

/**
 * Wait until the box that scrolls an element stops moving, such as after a smooth scroll, and read
 * where it rests.
 *
 * @param inside - The element, as for `readScrollingBox`
 * @returns The box's resting scroll position and the element's place in its content
 */
export async function readSettledScrollingBox(inside: Locator): Promise<ScrollingBoxPosition> {
  let last: ScrollingBoxPosition | undefined
  await expect.poll(async () => {
    const current = await readScrollingBox(inside)
    const isStill = current.top === last?.top
    last = current
    return isStill
  }).toBe(true)
  return last!
}

/**
 * Wait until an element stops moving, such as a calendar easing in or a tooltip gliding to a new place,
 * and read where it rests. It has stopped once every ending animation on it, its parts and what holds it
 * is over and two reads in a row give the same box, with the page drawing a frame before each read
 *
 * An animation the browser has queued but not yet started holds the element in its old place, so two
 * reads alone can match on a place the element is about to leave. Animations that never end, such as a
 * spinner, stay out of the wait, since waiting on them would stall every read. Movement no animation
 * drives shows only through the two reads
 *
 * A dialogue or popover mounts in its starting pose, and the motion library starts its entrance on the
 * next frame. Until a busy runner draws that frame nothing moves and no animation exists, so two reads
 * with no frame between them would take the starting pose as the resting place. So the helper waits for
 * as long as the page draws nothing, a paused page clock included
 *
 * @param element - The element to measure
 * @returns The element's resting box
 */
export async function readSettledBox(element: Locator): Promise<NonNullable<Awaited<ReturnType<Locator['boundingBox']>>>> {
  let last: Awaited<ReturnType<Locator['boundingBox']>> = null
  await expect.poll(async () => {
    await element.evaluate(async (node) => {
      await new Promise((resolve) => requestAnimationFrame(resolve))
      const moving = document.getAnimations().filter((animation) => {
        const target = animation.effect instanceof KeyframeEffect ? animation.effect.target : null
        return target !== null && (target.contains(node) || node.contains(target))
          && animation.effect?.getComputedTiming().endTime !== Infinity
      })
      await Promise.all(moving.map((animation) => animation.finished.catch(() => undefined)))
    })
    const current = await element.boundingBox()
    const isStill = current !== null && JSON.stringify(current) === JSON.stringify(last)
    last = current
    return isStill
  }).toBe(true)
  return last!
}

/**
 * Waits until the delete panel in the Edit account dialogue has finished opening and has stopped moving
 *
 * The panel grows in over a fraction of a second and hands focus to its first control when it has finished,
 * which is the app's own mark of the end. A press landing before it makes Playwright scroll the body to the
 * control while the panel is still growing, so the control slides between mouse down and up and no click fires.
 * The panel then scrolls itself into view, so its box is read once that has ended too
 *
 * @param dialogue - The Edit account dialogue
 */
export async function waitForDeletePanelOpen(dialogue: Locator): Promise<void> {
  const panel = dialogue.getByRole('group', { name: /^Delete .+\?$/ })
  await expect(panel.locator(':focus')).toHaveCount(1)
  await readSettledBox(panel)
}

// A value counts as settled once it reads the same on this many frames in a row, and a read that never settles
// within the frame limit fails rather than loops
const SETTLED_FRAMES = 6
const MAX_SETTLE_FRAMES = 300

/**
 * Waits for the page to paint the next frame
 *
 * A callback the app asked the page to run on its next frame, such as the focus a refused press moves to its
 * first problem, was asked before this one, so it has run once this returns. Nothing the page shows says it has,
 * since the field it focuses may already hold focus
 *
 * @param page - Page whose frame to wait for
 */
export async function nextFrame(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)))
}

/**
 * Waits until a dialogue's one-shot request for its opening focus has run, so it cannot move focus into
 * another field while the test types
 *
 * The dialogue asks for that focus once, on the frame after it mounts, and focusing selects a date segment's
 * digits, so it can land between a fill focusing a box and inserting the text. The request was made before the
 * field showed, so one frame after the field shows it has run, or it found no field and never moves focus.
 * Outside a dialogue this is a frame's wait and no more
 *
 * @param page - Page showing the field
 * @param field - A field, or a group of them, that the test is about to type into
 */
export async function waitForInitialFocus(page: Page, field: Locator): Promise<void> {
  await expect(field).toBeVisible()
  await nextFrame(page)
}

/**
 * Reads a value again frame by frame until it stops changing, failing when it keeps changing
 *
 * @param page - Page whose frames pace the reads
 * @param what - What is read, named in the failure
 * @param readOnce - One read of the value
 * @returns The value once it has read the same on several frames in a row
 */
export async function readSettled(page: Page, what: string, readOnce: () => Promise<string>): Promise<string> {
  let value = await readOnce()
  let unchanged = 0
  for (let frame = 0; frame < MAX_SETTLE_FRAMES; frame += 1) {
    await nextFrame(page)
    const next = await readOnce()
    unchanged = next === value ? unchanged + 1 : 0
    value = next
    if (unchanged >= SETTLED_FRAMES) return value
  }
  throw new Error(`${what} was still changing after ${MAX_SETTLE_FRAMES} frames`)
}

/**
 * Measure the room left between the element's bottom and the bottom of what its scrolling box shows.
 *
 * @param position - A reading from `readScrollingBox` or `readSettledScrollingBox`
 * @returns The room in CSS pixels, negative when the element runs past what the box shows
 */
export function roomBelow(position: ScrollingBoxPosition): number {
  return position.top + position.clientHeight - position.elementBottom
}
