import { expect, test, type Page } from '@playwright/test'

import { asUser, createAccount, signUpUser, type TestUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { getAccountRow } from '../support/selectors'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: which logo an account row draws doesn't depend on the width

const FAVICON_SERVICE_PATTERN = 'https://t2.gstatic.com/faviconV2**'

// A name is taken once per country across the database, so each run needs a name of its own
const RUN_TAG = crypto.randomUUID().slice(0, 8)

// The icon service answers a website with no icon as "not found" with a 16px grey globe. The page can't
// tell that globe from a real logo except by its size
const BANKS = [
  { name: `Tiny Bank ${RUN_TAG}`, website: 'https://tiny.example', logoWidth: 16, status: 404 },
  { name: `Small Bank ${RUN_TAG}`, website: 'https://small.example', logoWidth: 32, status: 200 },
  { name: `Broken Bank ${RUN_TAG}`, website: 'https://broken.example', logoWidth: null, status: 200 },
]

function iconFor(width: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${width}"><rect width="${width}" height="${width}" fill="#0a6"/></svg>`
}

// Answers the icon service from the browser, so the test needs no outside network and controls each size
async function stubIconService(page: Page) {
  await page.route(FAVICON_SERVICE_PATTERN, async (route) => {
    const requested = decodeURIComponent(new URL(route.request().url()).searchParams.get('url') ?? '')
    const bank = BANKS.find((item) => requested.startsWith(item.website))
    if (!bank || bank.logoWidth === null) {
      await route.abort()
      return
    }
    await route.fulfill({ status: bank.status, contentType: 'image/svg+xml', body: iconFor(bank.logoWidth) })
  })
}

async function seedAccountAt(request: Parameters<typeof createAccount>[0], user: TestUser, bank: (typeof BANKS)[number]) {
  const created = await request.post(`${API_BASE_URL}/institutions`, {
    headers: asUser(user),
    data: { name: bank.name, country_code: 'US', website: bank.website },
  })
  expect(created.status()).toBe(201)
  const { id } = (await created.json()) as { id: string }
  await createAccount(request, user, { name: `${bank.name} account`, institutionId: id })
}

test('shows a logo the icon service returns wider than 16px, and the bank initial for a 16px globe or a failed load', async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  for (const bank of BANKS) await seedAccountAt(request, user, bank)

  await stubIconService(page)
  await logInViaApi(page, user)
  await openPage(page, '/accounts')

  const row = (name: string) => getAccountRow(page, `${name} account`)

  for (const bank of BANKS.filter((item) => item.logoWidth === null || item.logoWidth <= 16)) {
    await expect(row(bank.name).getByText(bank.name.charAt(0), { exact: true })).toBeVisible()
    await expect(row(bank.name).getByRole('img')).toHaveCount(0)
  }

  const small = BANKS[1]
  await expect(row(small.name).getByRole('img', { name: `${small.name} logo` })).toHaveJSProperty(
    'naturalWidth',
    small.logoWidth,
  )
  await expect(row(small.name).getByText(small.name.charAt(0), { exact: true })).toHaveCount(0)
})
