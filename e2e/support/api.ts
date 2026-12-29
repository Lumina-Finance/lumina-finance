/**
 * Creating a user's data over the API, so a spec starts from the state it wants to test
 * rather than clicking its way there through behaviour it is not testing.
 */

import { createHmac } from 'node:crypto'

import { expect, type APIRequestContext } from '@playwright/test'

import { tokenFromLink, waitForConfirmationLink } from './mail'
import { API_BASE_URL } from './target'

// Satisfies the backend's password policy: twelve to a hundred and twenty-eight characters,
// with an uppercase letter, a digit and a special character
export const TEST_PASSWORD = 'E2ePassw0rd!'

// The browser runs in this zone too, set on the Playwright config, because the signup form
// takes its default from the browser and a spec asserting on a date would otherwise depend
// on where the machine running it happens to be
export const TEST_TIMEZONE = 'America/Toronto'

// Signup requires a base currency. Every seeded account uses it as well, since a transaction
// in a currency other than its account's needs an exchange rate supplied with it
export const TEST_CURRENCY = 'CAD'

// The container seeds this one alongside the system categories, so every spec has a merchant to
// name without creating one
const SYSTEM_MERCHANT = 'Unknown'

export interface TestUser {
  email: string
  password: string
  firstName: string

  /** Bearer token for calling the API as this user */
  accessToken: string

  /** The authenticator secret once the user has one, so a sign-in can answer the second-factor step */
  totpSecret?: string
}

/**
 * Sign a new user up and return their credentials.
 *
 * Every call makes its own email address. That is what keeps one spec's data out of another's
 * and lets them all run at once against a single instance.
 *
 * @param request - Playwright request context, with requests sent to the configured API target
 * @param options - Base currency, for a spec whose subject depends on it, `TEST_CURRENCY` otherwise
 * @returns The credentials of the user that was created
 * @throws When signup does not answer 204, no confirmation email arrives, or confirming does not answer 201
 */
export async function signUpUser(
  request: APIRequestContext,
  { baseCurrency = TEST_CURRENCY }: { baseCurrency?: string } = {},
): Promise<TestUser> {
  const email = `e2e-${crypto.randomUUID()}@example.com`
  const firstName = 'Test'

  const requested = await request.post(`${API_BASE_URL}/auth/signup`, {
    data: {
      email,
      first_name: firstName,
      tz: TEST_TIMEZONE,
      base_currency: baseCurrency,
    },
  })
  if (requested.status() !== 204) {
    throw new Error(`signup for ${email} answered ${requested.status()}: ${await requested.text()}`)
  }

  // Nothing exists until the emailed link is used, and the password is chosen there
  const token = tokenFromLink(await waitForConfirmationLink(email))
  const response = await request.post(`${API_BASE_URL}/auth/signup/confirm`, {
    data: { token, new_password: TEST_PASSWORD },
  })

  if (response.status() !== 201) {
    throw new Error(`confirming the signup for ${email} answered ${response.status()}: ${await response.text()}`)
  }

  const body = (await response.json()) as { access_token?: string }
  if (body.access_token === undefined) {
    throw new Error(`signup for ${email} answered 201 without an access token`)
  }

  return { email, password: TEST_PASSWORD, firstName, accessToken: body.access_token }
}

/**
 * Build the authorization header for calls made as a signed-up user.
 */
export function asUser(user: TestUser): Record<string, string> {
  return { Authorization: `Bearer ${user.accessToken}` }
}

/**
 * The code an authenticator app shows for a secret, as RFC 6238 defines it.
 *
 * @param secret - The base32 secret the server gave at setup
 * @param stepsAhead - How many 30-second steps past the current one to compute the code for
 * @returns The six-digit code
 */
export function totpCode(secret: string, stepsAhead = 0): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  const bits = [...secret.replace(/=+$/, '').toUpperCase()]
    .map((char) => alphabet.indexOf(char).toString(2).padStart(5, '0'))
    .join('')
  const key = Buffer.from(bits.match(/.{8}/g)?.map((byte) => parseInt(byte, 2)) ?? [])

  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + stepsAhead))
  const digest = createHmac('sha1', key).update(counter).digest()
  const offset = digest[digest.length - 1] & 0x0f
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

/**
 * Set up an authenticator app as the user's second factor.
 *
 * The confirming code is recorded as used, so a sign-in afterwards needs the next step's code.
 *
 * @param request - Playwright request context, with requests sent to the configured API target
 * @param user - The user to protect
 * @returns The authenticator secret, for working out codes with `totpCode`
 * @throws When any step of setup is refused
 */
export async function enrollTotp(request: APIRequestContext, user: TestUser): Promise<string> {
  const headers = asUser(user)
  const setup = await request.post(`${API_BASE_URL}/auth/2fa/setup`, {
    headers,
    data: { step_up: { password: user.password } },
  })
  const { secret } = (await setup.json()) as { secret: string }
  const confirm = await request.post(`${API_BASE_URL}/auth/2fa/confirm`, { headers, data: { code: totpCode(secret) } })
  const complete = await request.post(`${API_BASE_URL}/auth/2fa/complete`, { headers })

  for (const [step, response] of Object.entries({ setup, confirm, complete })) {
    if (!response.ok()) throw new Error(`2FA ${step} answered ${response.status()}: ${await response.text()}`)
  }
  return secret
}

/**
 * Today's date where the browser and the seeded data agree it is.
 *
 * A transaction's date is a plain calendar date the API stores as given, so seeding "now" from
 * the machine running the suite would put a transaction on tomorrow's date whenever that machine
 * is east of the zone the browser is pinned to.
 *
 * @param now - The moment taken as now, for a test that pins the browser's clock to it
 * @returns The date as YYYY-MM-DD
 */
export function todayInTestTimezone(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TEST_TIMEZONE }).format(now)
}

/**
 * Today as the app writes a day with its year, such as Oct 5, 2026, in the zone the user signed up with
 */
export function formatToday(): string {
  return new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric', year: 'numeric', timeZone: TEST_TIMEZONE }).format(new Date())
}

/**
 * A date as the app writes a day with its year, such as Oct 5, 2026
 *
 * @param date - The date as YYYY-MM-DD
 */
export function formatDateLabel(date: string): string {
  return new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))
}

/**
 * The date a number of days from today, in the timezone the browser and the seeded data share
 *
 * Steps whole calendar days in UTC, where no daylight saving change can skip or repeat one
 *
 * @param days - Days to step, negative for the past
 * @returns The date as YYYY-MM-DD
 */
export function daysFromTodayInTestTimezone(days: number): string {
  return addDays(todayInTestTimezone(), days)
}

/**
 * A date a number of whole calendar days from another, stepped in UTC where no daylight saving change
 * can skip or repeat a day
 *
 * @param date - The date as YYYY-MM-DD
 * @param days - Days to step, negative for the past
 * @returns The date as YYYY-MM-DD
 */
export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
}

/**
 * The moment a date begins in the timezone the browser and the seeded data share
 *
 * Reads the zone's offset at midnight UTC on that date, which matches its midnight because daylight
 * saving changes there at 2 am
 *
 * @param date - The date as YYYY-MM-DD
 * @returns Local midnight on that date
 */
export function startOfDayInTestTimezone(date: string): Date {
  const offset = new Intl.DateTimeFormat('en-US', { timeZone: TEST_TIMEZONE, timeZoneName: 'longOffset' })
    .formatToParts(new Date(`${date}T00:00:00Z`))
    .find((part) => part.type === 'timeZoneName')!.value.replace('GMT', '')
  return new Date(`${date}T00:00:00${offset}`)
}

// A monthly budget's period has to start on the day its cadence is anchored to, and the API
// refuses any other day rather than moving it
const BUDGET_ANCHOR_DAY = 1

/**
 * The first of the previous month, so seeded budget history is already complete
 *
 * Read the calendar month once in the suite's timezone, including January's year rollover
 *
 * @returns The date as YYYY-MM-DD
 */
export function budgetPeriodStart(now = new Date()): string {
  const [year, month] = new Intl.DateTimeFormat('en-CA', { timeZone: TEST_TIMEZONE })
    .format(now).split('-').map(Number)
  const previousMonth = month === 1 ? 12 : month - 1
  const previousYear = month === 1 ? year - 1 : year
  return `${previousYear}-${String(previousMonth).padStart(2, '0')}-${String(BUDGET_ANCHOR_DAY).padStart(2, '0')}`
}

/**
 * Look up a system record the container seeded, by its exact name.
 *
 * @param request - Playwright request context
 * @param user - User whose view of the records is read
 * @param kind - Which collection to search
 * @param name - Exact name as seeded
 * @returns The record's id
 * @throws When the collection cannot be read, or holds no record of that name
 */
export async function findReferenceId(
  request: APIRequestContext,
  user: TestUser,
  kind: 'categories' | 'merchants',
  name: string,
): Promise<string> {
  const response = await request.get(`${API_BASE_URL}/${kind}`, { headers: asUser(user) })
  if (!response.ok()) {
    throw new Error(`reading ${kind} answered ${response.status()}: ${await response.text()}`)
  }

  const records = (await response.json()) as { id: string; name: string }[]
  const match = records.find((record) => record.name === name)
  if (match === undefined) {
    throw new Error(`no ${kind} record named ${JSON.stringify(name)}`)
  }
  return match.id
}

/**
 * Create an institution over the API, in Canada with an example.com website unless `details` say otherwise.
 *
 * @param request - Playwright request context
 * @param user - Who adds the institution
 * @param name - Institution name
 * @param details - A website and logo address to use in place of the default website
 * @returns The institution's id
 * @throws When creation does not answer 201
 */
export async function createInstitution(
  request: APIRequestContext,
  user: TestUser,
  name: string,
  details: { website?: string; logo_url?: string } = {},
): Promise<string> {
  const response = await request.post(`${API_BASE_URL}/institutions`, {
    headers: asUser(user),
    data: { name, country_code: 'CA', website: 'https://example.com', ...details },
  })
  if (response.status() !== 201) {
    throw new Error(`creating institution ${name} answered ${response.status()}: ${await response.text()}`)
  }

  const body = (await response.json()) as { id: string }
  return body.id
}

export interface CreateCategoryOptions {
  name: string
  kind?: 'expense' | 'income' | 'transfer'
}

/**
 * Create a category over the API.
 *
 * @param request - Playwright request context
 * @param user - Category owner
 * @param options - What to create, defaulting to an expense category of the user's own
 * @returns The category's id
 * @throws When creation does not answer 201
 */
export async function createCategory(
  request: APIRequestContext,
  user: TestUser,
  options: CreateCategoryOptions,
): Promise<string> {
  const response = await request.post(`${API_BASE_URL}/categories`, {
    headers: asUser(user),
    data: { name: options.name, kind: options.kind ?? 'expense' },
  })
  if (response.status() !== 201) {
    throw new Error(`creating category ${options.name} answered ${response.status()}: ${await response.text()}`)
  }

  const body = (await response.json()) as { id: string }
  return body.id
}

export interface SeededAccount {
  id: string
  name: string
  currency: string
}

export interface CreateAccountOptions {
  name: string

  /** Must agree with the type, as the API checks the pair rather than deriving one from the other */
  accountKind?: string
  accountType?: string
  currency?: string
  institutionId?: string

  /** Signed opening balance in minor units */
  startingBalance?: number

  /** Credit limit in minor units, for a revolving account */
  creditLimit?: number

  /** Links the account to a tax-advantaged category, and its row and its institution's header carry the tag */
  taxAdvantagedCategoryId?: string
}

/**
 * Create an account over the API.
 *
 * @param request - Playwright request context
 * @param user - Account owner
 * @param options - What to create, defaulting to a chequing account in the test currency
 * @returns The account that was created
 * @throws When creation does not answer 201
 */
export async function createAccount(
  request: APIRequestContext,
  user: TestUser,
  options: CreateAccountOptions,
): Promise<SeededAccount> {
  const currency = options.currency ?? TEST_CURRENCY

  const response = await request.post(`${API_BASE_URL}/accounts`, {
    headers: asUser(user),
    data: {
      account_kind: options.accountKind ?? 'asset',
      account_type: options.accountType ?? 'checking',
      name: options.name,
      currency,
      institution_id: options.institutionId,
      starting_balance: options.startingBalance ?? null,
      credit_limit: options.creditLimit,
      tax_advantaged_category_id: options.taxAdvantagedCategoryId,
    },
  })

  if (response.status() !== 201) {
    throw new Error(`creating account ${options.name} answered ${response.status()}: ${await response.text()}`)
  }

  const body = (await response.json()) as { id: string }
  return { id: body.id, name: options.name, currency }
}

/**
 * Create a tax-deferred tax-advantaged category in Canadian dollars, with no lifetime limit, over the API.
 *
 * @param request - Playwright request context
 * @param user - Category owner
 * @param name - The category's name
 * @returns The category's id
 * @throws When creation does not answer 201
 */
export async function createTaxAdvantagedCategory(
  request: APIRequestContext,
  user: TestUser,
  name: string,
): Promise<string> {
  const response = await request.post(`${API_BASE_URL}/tax-advantaged-categories`, {
    headers: asUser(user),
    data: { name, tax_treatment: 'tax_deferred', currency: 'CAD', lifetime_contribution_limit: null },
  })

  if (response.status() !== 201) {
    throw new Error(`creating tax-advantaged category ${name} answered ${response.status()}: ${await response.text()}`)
  }

  return ((await response.json()) as { id: string }).id
}

export interface CreateTransactionOptions {
  accountId: string

  /** Exact name of a seeded system category, such as Groceries */
  categoryName: string

  /** Signed minor units, so -4250 is $42.50 going out and 4250 is $42.50 coming in */
  amount: number

  /** Plain calendar date as YYYY-MM-DD, defaulting to today in the pinned zone */
  date?: string
  currency?: string

  /** Needed with a currency other than the account's, which only a direct request can record */
  fxRate?: number
  notes?: string

  /** A merchant the spec has made, for a spec that asserts on it */
  merchantName?: string
  tagIds?: string[]
}

/**
 * Create a transaction over the API.
 *
 * The merchant is the seeded system record unless the spec names one it made, since every create
 * requires one and most specs don't assert on it.
 *
 * @param request - Playwright request context
 * @param user - Transaction owner
 * @param options - What to record
 * @returns The transaction's id
 * @throws When creation does not answer 201
 */
export async function createTransaction(
  request: APIRequestContext,
  user: TestUser,
  options: CreateTransactionOptions,
): Promise<string> {
  const [categoryId, merchantId] = await Promise.all([
    findReferenceId(request, user, 'categories', options.categoryName),
    findReferenceId(request, user, 'merchants', options.merchantName ?? SYSTEM_MERCHANT),
  ])

  const response = await request.post(`${API_BASE_URL}/transactions`, {
    headers: asUser(user),
    data: {
      account_id: options.accountId,
      dt: options.date ?? todayInTestTimezone(),
      category_id: categoryId,
      merchant_id: merchantId,
      amount: options.amount,
      currency: options.currency ?? TEST_CURRENCY,
      fx_rate: options.fxRate,
      notes: options.notes,
      tag_ids: options.tagIds,
    },
  })

  if (response.status() !== 201) {
    throw new Error(
      `recording ${options.amount} in ${options.categoryName} answered ${response.status()}: ${await response.text()}`,
    )
  }

  const body = (await response.json()) as { id: string }
  return body.id
}

export interface CreateMonthlyBudgetOptions {
  name: string

  /** Exact names of the seeded system categories the budget tracks */
  categoryNames: string[]

  /** Spending limit for the period, in minor units */
  overallLimit: number

  /**
   * Where the period starts, as YYYY-MM-DD, which must be the first of a month.
   *
   * Defaults to the previous month. Capture and pass it explicitly when transactions must
   * belong to the same period, so separate clock reads cannot split fixtures across months
   */
  periodStart?: string
  currency?: string

  /** False makes a one-off budget with the single period at periodStart. Defaults to recurring */
  recurs?: boolean
}

/**
 * Create a monthly budget, recurring unless asked otherwise, funded from the previous month unless a start is supplied
 *
 * Monthly is the only cadence here because it is the only one a spec needs. The others take
 * different anchor fields, which the API checks rather than infers.
 *
 * The limit and the period start go together on purpose. Leaving them off is accepted and
 * creates a base budget with no period at all, whose card then reads "Not set" and tracks
 * nothing, so a spec seeded that way asserts against a budget that was never watching.
 *
 * @param request - Playwright request context
 * @param user - Budget owner
 * @param options - What to create
 * @returns The base budget's id
 * @throws When creation does not answer 201
 */
export async function createMonthlyBudget(
  request: APIRequestContext,
  user: TestUser,
  options: CreateMonthlyBudgetOptions,
): Promise<string> {
  const categoryIds = await Promise.all(
    options.categoryNames.map((name) => findReferenceId(request, user, 'categories', name)),
  )

  const response = await request.post(`${API_BASE_URL}/base-budgets`, {
    headers: asUser(user),
    data: {
      name: options.name,
      currency: options.currency ?? TEST_CURRENCY,
      recurrence_freq: 'monthly',
      recurs: options.recurs ?? true,
      recurrence_dom: BUDGET_ANCHOR_DAY,
      category_ids: categoryIds,
      period_start: options.periodStart ?? budgetPeriodStart(),
      overall_limit: options.overallLimit,
    },
  })

  if (response.status() !== 201) {
    throw new Error(`creating budget ${options.name} answered ${response.status()}: ${await response.text()}`)
  }

  const body = (await response.json()) as { id: string }
  return body.id
}

// How long a save may go on. The longest save a test asks for, 4,500 rows, took 14.6 seconds on a host busy
// with other runs, so this is eight times that. The app itself waits five minutes for a save, and one
// still going past this is stuck rather than slow
const STAGED_RUN_SAVE_TIMEOUT_MS = 120_000

/**
 * Saves a staged import run and waits for the save to be done. The server answers the request to save
 * at once, so this then asks how it is going until it is
 *
 * @param request - Playwright request context
 * @param headers - Headers that sign the request in as the run's owner
 * @param runId - Staged run to save
 * @param path - What follows the run's address to reach its save, the generic one by default
 * @throws When the save does not finish with the summary
 */
export async function saveStagedRun(
  request: APIRequestContext,
  headers: Record<string, string>,
  runId: string,
  path = 'commit',
): Promise<void> {
  const url = `${API_BASE_URL}/transactions/import/runs/${runId}/${path}`
  const asked = await request.post(url, { headers })
  if (asked.status() === 200) return
  expect(asked.status()).toBe(202)

  // A refused save answers its refusal at once, so only a save still going is waited for
  const askHowItIsGoing = async () => (await request.get(url, { headers })).status()
  await expect
    .poll(askHowItIsGoing, { timeout: STAGED_RUN_SAVE_TIMEOUT_MS, message: `Waiting for the save of staged run ${runId}` })
    .not.toBe(202)
  expect(await askHowItIsGoing(), `The save of staged run ${runId} was refused`).toBe(200)
}

/**
 * Counts every transaction in a user's ledger, reading the list a page at a time
 *
 * @param request - Playwright request context
 * @param user - Ledger owner
 * @returns How many transactions the ledger holds
 * @throws When a page of the list does not answer 200
 */
export async function countLedgerTransactions(request: APIRequestContext, user: TestUser): Promise<number> {
  let count = 0
  for (let offset = 0; ; offset += 50) {
    const response = await request.get(`${API_BASE_URL}/transactions`, {
      headers: asUser(user),
      params: { limit: 50, offset },
    })
    if (response.status() !== 200) {
      throw new Error(`listing transactions answered ${response.status()}: ${await response.text()}`)
    }

    const page = (await response.json()) as unknown[]
    count += page.length
    if (page.length < 50) return count
  }
}

/**
 * Creates one row for each name in a list that takes only a name, such as tags or merchants
 *
 * @param request - Playwright request context
 * @param user - Owner of the rows
 * @param endpoint - The list's path under the API, such as `tags`
 * @param names - Names to create, in the order given
 */
export async function seedNamedRows(
  request: APIRequestContext,
  user: TestUser,
  endpoint: string,
  names: string[],
): Promise<void> {
  for (const name of names) {
    const created = await request.post(`${API_BASE_URL}/${endpoint}`, { headers: asUser(user), data: { name } })
    expect(created.status()).toBe(201)
  }
}

/** What a ledger transaction says of the merchant, category and tags it was filed under */
export type LedgerTransaction = {
  id: string

  /** Signed, in the currency's minor units */
  amount: number
  merchant_name: string | null
  category_id: string
  tags: { name: string }[]
}

/**
 * Reads every transaction in a user's ledger, a page at a time, as the list answers
 *
 * @param request - Playwright request context
 * @param user - Ledger owner
 * @returns The transactions in the list's order
 * @throws When a page of the list does not answer 200
 */
export async function listLedgerTransactions(request: APIRequestContext, user: TestUser): Promise<LedgerTransaction[]> {
  const transactions: LedgerTransaction[] = []
  for (let offset = 0; ; offset += 50) {
    const response = await request.get(`${API_BASE_URL}/transactions`, {
      headers: asUser(user),
      params: { limit: 50, offset },
    })
    if (response.status() !== 200) {
      throw new Error(`listing transactions answered ${response.status()}: ${await response.text()}`)
    }

    const page = (await response.json()) as LedgerTransaction[]
    transactions.push(...page)
    if (page.length < 50) return transactions
  }
}
