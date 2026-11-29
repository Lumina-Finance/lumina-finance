import { expect, test, type APIRequestContext, type Page, type Route } from '@playwright/test'

import { signUpUser } from '../support/api'
import { chooseFromDropdown, logInViaApi, openPage, waitForSavedCache } from '../support/app'
import { API_BASE_URL, BASE_URL } from '../support/target'

// Runs on desktop only: the sign-in and sign-up pages read the same at every size, and the long-name test sets
// the phone width it checks itself

// No identity provider runs beside the suite, so the provider list and its answers are mocked, and the
// confirmation link is a token the page reads without checking, as it does to pick its wording
const PROVIDER = { slug: 'example', display_name: 'Example' }
const ADDRESS = 'ada@example.com'
const CORS = { 'access-control-allow-origin': new URL(BASE_URL).origin, 'access-control-allow-credentials': 'true' }

/** Answer a request as the server would, with the headers a page on another origin needs to read it */
function answer(route: Route, status: number, json?: unknown) {
  return route.fulfill({ status, headers: CORS, json })
}

/** Offer the given providers on the login and sign-up pages */
async function offerProviders(page: Page, providers: Array<typeof PROVIDER>) {
  await page.route(`${API_BASE_URL}/auth/oidc/providers`, (route) => answer(route, 200, { providers }))
}

/** The link a provider sign-up emails, whose payload names the address and the provider */
function confirmationLink(slug = PROVIDER.slug) {
  const payload = { email: ADDRESS, provider_link: { provider_slug: slug, subject: 'subject-1' } }
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `/confirm-email?token=header.${encoded}.signature`
}

test('keeps the mark and the label of a long provider name inside its button on a phone', async ({ page }) => {
  // Longer than the button at this width, though within the 100 characters a display name may have
  const name = 'Example Identity Provider Enterprise Login'
  await page.setViewportSize({ width: 390, height: 844 })
  await offerProviders(page, [{ slug: 'example', display_name: name }])

  await page.goto('/login')
  const button = page.getByRole('button', { name: `Continue with ${name}` })
  await expect(button).toBeVisible()

  const layout = await button.evaluate((node) => {
    const bounds = node.getBoundingClientRect()
    const outside = [...node.querySelectorAll('*')]
      .filter((element) => {
        const box = element.getBoundingClientRect()
        return box.width > 0 && (box.left < bounds.left - 1 || box.right > bounds.right + 1)
      })
      .map((element) => element.tagName.toLowerCase())
    const label = [...node.querySelectorAll('span')].find((element) => element.textContent?.startsWith('Continue with'))
    return {
      outside,
      ellipsis: label !== undefined && getComputedStyle(label).textOverflow === 'ellipsis' && label.scrollWidth > label.clientWidth,
      title: label?.title ?? null,
    }
  })
  expect(layout).toEqual({ outside: [], ellipsis: true, title: `Continue with ${name}` })
})

test('asks for the provider on the confirm page and sends the link with the sign-in', async ({ page }) => {
  await offerProviders(page, [PROVIDER])
  let body: unknown
  await page.route(`${API_BASE_URL}/auth/oidc/example/authorize`, (route) => {
    body = route.request().postDataJSON()
    // Leaves for a page of the app standing in for the provider, so nothing else is contacted
    return answer(route, 200, { authorization_url: `${BASE_URL}/login?native=no` })
  })

  await page.goto(confirmationLink())

  await expect(page.getByRole('heading', { name: 'Confirm your email' })).toBeVisible()
  await expect(page.getByText(`Please confirm to finish creating your account for ${ADDRESS}. You'll sign in with Example.`)).toBeVisible()
  await expect(page.getByLabel('Password', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Continue with Example' }).click()

  await expect.poll(() => body).toEqual({ signup_token: expect.stringContaining('.') })
})

test('offers the provider on the confirm page in a browser that saved the provider list while signed in', async ({ page, request }) => {
  const other = await signUpUser(request)
  await offerProviders(page, [PROVIDER])
  await logInViaApi(page, other)

  // The security settings list the providers, so the list lands in the cache this browser saves
  await openPage(page, '/settings#security')
  await expect(page.locator('#security').getByText(PROVIDER.display_name)).toBeVisible()
  await waitForSavedCache(page, [`"display_name":"${PROVIDER.display_name}"`])

  await page.goto(confirmationLink())

  await expect(page.getByRole('button', { name: 'Continue with Example' })).toBeVisible()
})

test('says a refused link is not valid', async ({ page }) => {
  await offerProviders(page, [PROVIDER])
  await page.route(`${API_BASE_URL}/auth/oidc/example/authorize`, (route) =>
    answer(route, 400, { detail: 'Invalid or expired confirmation link' }))

  await page.goto(confirmationLink())
  await page.getByRole('button', { name: 'Continue with Example' }).click()

  await expect(page.getByRole('heading', { name: 'Link not valid' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Continue with Example' })).toHaveCount(0)
})

test('says the link is not valid once its provider is no longer offered', async ({ page }) => {
  await offerProviders(page, [])

  await page.goto(confirmationLink())

  await expect(page.getByRole('heading', { name: 'Link not valid' })).toBeVisible()
})

test('says the sign-in providers could not be loaded rather than calling the link not valid', async ({ page }) => {
  await page.route(`${API_BASE_URL}/auth/oidc/providers`, (route) => answer(route, 500, { detail: 'Server error' }))

  await page.goto(confirmationLink())

  await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Confirm your email' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Link not valid' })).toHaveCount(0)
})

test('shows the check your email view once the profile form is sent', async ({ page }) => {
  await page.route(`${API_BASE_URL}/auth/oidc/callback`, (route) =>
    answer(route, 200, { onboarding_required: true, onboarding_token: 'onboarding', email: ADDRESS, first_name: 'Ada', last_name: null }))
  await page.route(`${API_BASE_URL}/auth/oidc/signup`, (route) => answer(route, 204))

  await page.goto('/auth/oidc/callback?code=provider-code&state=provider-state')
  await chooseFromDropdown(page.locator('body'), 'Base currency', /CAD/)
  await page.getByRole('button', { name: 'Create account' }).click()

  await expect(page.getByRole('status')).toHaveText('Check your email to finish creating your account')
  await expect(page.getByText(`We've sent a message to ${ADDRESS}.`)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Back to login' })).toBeVisible()
})

test('says registration is closed when a link opened while signed in to another account is refused', async ({ page, request }) => {
  const other = await signUpUser(request)
  await page.route(`${API_BASE_URL}/auth/oidc/callback`, (route) =>
    answer(route, 403, { detail: 'Registration is closed on this instance' }))
  await logInViaApi(page, other)

  await page.goto('/auth/oidc/callback?code=provider-code&state=signup.provider-state')

  await expect(page.getByText('Registration is closed on this instance.')).toBeVisible()
  await page.getByRole('button', { name: 'Back to the app' }).click()
  await expect(page).toHaveURL(`${BASE_URL}/`)
})

/**
 * Send the provider sign-up started from the link straight back to the callback page with a sign-up state, as the
 * server starts it, and answer that return with a session for a new account. Returns the calls each callback took
 */
async function returnFromProviderAsNewAccount(page: Page, request: APIRequestContext) {
  const created = await signUpUser(request)
  const session = await request.post(`${API_BASE_URL}/auth/login`, { data: { email: created.email, password: created.password } })
  expect(session.status()).toBe(200)
  const signIn = await session.json()

  await offerProviders(page, [PROVIDER])
  await page.route(`${API_BASE_URL}/auth/oidc/example/authorize`, (route) =>
    answer(route, 200, { authorization_url: `${BASE_URL}/auth/oidc/callback?code=provider-code&state=signup.provider-state` }))
  const calls = { signIn: 0, link: 0 }
  await page.route(`${API_BASE_URL}/auth/oidc/callback`, (route) => {
    calls.signIn += 1
    return answer(route, 200, signIn)
  })
  await page.route(`${API_BASE_URL}/auth/oidc/link/callback`, (route) => {
    calls.link += 1
    return answer(route, 401, { detail: 'Single sign-on failed' })
  })
  return calls
}

/** Make this browser refuse every use of session storage, as one set to block site data does */
async function blockSessionStorage(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'sessionStorage', {
      get() {
        throw new DOMException('Blocked', 'SecurityError')
      },
    })
  })
}

/** Whether the page can reach session storage at all */
function canReachSessionStorage(page: Page) {
  return page.evaluate(() => {
    try {
      return window.sessionStorage !== null
    } catch {
      return false
    }
  })
}

test('finishes a link opened in a browser that blocks session storage and is signed in to another account', async ({ page, request }) => {
  const other = await signUpUser(request)
  await blockSessionStorage(page)
  const calls = await returnFromProviderAsNewAccount(page, request)

  await logInViaApi(page, other)
  await page.goto(confirmationLink())
  expect(await canReachSessionStorage(page)).toBe(false)
  await page.getByRole('button', { name: 'Continue with Example' }).click()

  // The return completes as a sign-in, not a link to the account this browser was signed in to
  await expect(page).toHaveURL(`${BASE_URL}/`)
  expect(calls).toEqual({ signIn: 1, link: 0 })
})

test('finishes a link opened in a browser that blocks session storage with no one signed in', async ({ page, request }) => {
  await blockSessionStorage(page)
  const calls = await returnFromProviderAsNewAccount(page, request)

  await page.goto(confirmationLink())
  expect(await canReachSessionStorage(page)).toBe(false)
  await page.getByRole('button', { name: 'Continue with Example' }).click()

  await expect(page).toHaveURL(`${BASE_URL}/`)
  expect(calls).toEqual({ signIn: 1, link: 0 })
})
