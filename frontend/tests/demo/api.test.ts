/**
 * Covers how the demo answers the app's requests from its recording: a recorded read comes back as
 * the server gave it, and nothing the app asks the API for reaches the network
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchFromServer } from '@/api/server'
import { DEMO_REFUSAL_STATUS, DEMO_SAVE_REFUSAL, DEMO_VIEW_REFUSAL, installRecordedApi } from '@/demo/api'
import type { DemoRecording } from '@/demo/recording'

// The page's own address. An API base without a host is read against it
const PAGE_ORIGIN = 'http://demo.test'

const accounts = [{ id: 'chequing', name: 'Everyday Chequing', current_balance: 125_000 }]
const rent = { id: 'rent', description: 'Parkside Property Management', amount: -165_000 }

const recording: DemoRecording = {
  instant: '2026-11-15T14:00:00.000Z',
  user: {
    id: 'demo-user',
    email: 'demo@example.com',
    first_name: 'Demo',
    last_name: null,
    tz: 'America/Toronto',
    base_currency: 'CAD',
    date_format: 'month-day-year',
    import_rules_mode: 'automatic',
    created_at: '2024-11-15T00:00:00Z',
    second_factor_reenrollment_required: false,
    deletion_due_at: null,
  },
  responses: {
    'GET /accounts?include_archived=false&sort=name': { status: 200, body: accounts },
    'GET /transactions/import/last': { status: 404, body: { detail: 'No import yet' } },
    'GET /transactions?limit=15&offset=0': { status: 200, body: [rent] },
  },
}

const networkFetch = vi.fn()
const pageReplace = vi.fn()

beforeEach(() => {
  networkFetch.mockReset()
  networkFetch.mockResolvedValue(new Response('emoji data'))
  pageReplace.mockReset()
  vi.stubGlobal('location', { origin: PAGE_ORIGIN, replace: pageReplace })
  vi.stubGlobal('fetch', networkFetch)
  installRecordedApi(recording)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function readAnswer(response: Response): Promise<{ status: number; body: unknown }> {
  return { status: response.status, body: await response.json() }
}

describe('installRecordedApi', () => {
  it('answers a recorded read as the server did, whatever order its query was sent in', async () => {
    const response = await fetchFromServer('/accounts?sort=name&include_archived=false')

    expect(await readAnswer(response)).toEqual({ status: 200, body: accounts })
    expect(networkFetch).not.toHaveBeenCalled()
  })

  it('answers a recorded refusal with its own status, as the screens expect from the server', async () => {
    const response = await fetchFromServer('/transactions/import/last')

    expect(await readAnswer(response)).toEqual({ status: 404, body: { detail: 'No import yet' } })
  })

  it('opens a transaction a recorded list holds with its item from the list', async () => {
    const response = await fetchFromServer('/transactions/rent')

    expect(await readAnswer(response)).toEqual({ status: 200, body: rent })
  })

  it('offers no refund to link, since linking is a change the demo refuses', async () => {
    const response = await fetchFromServer('/transactions/rent/refund-link-candidates')

    expect(await readAnswer(response)).toEqual({ status: 200, body: [] })
  })

  it.each([
    ['a read the recording lacks', '/accounts?include_archived=true', 'GET', DEMO_VIEW_REFUSAL],
    ['a transaction no recorded list holds', '/transactions/groceries', 'GET', DEMO_VIEW_REFUSAL],
    ['a change', '/accounts', 'POST', DEMO_SAVE_REFUSAL],
    ['a delete', '/accounts/chequing', 'DELETE', DEMO_SAVE_REFUSAL],
  ])('refuses %s with the demo explanation, without reaching the network', async (_label, path, method, sentence) => {
    const response = await fetchFromServer(path, { method })

    expect(await readAnswer(response)).toEqual({ status: DEMO_REFUSAL_STATUS, body: { detail: sentence } })
    expect(networkFetch).not.toHaveBeenCalled()
  })

  it('opens the demo again from its first screen when the visitor signs out', async () => {
    void fetchFromServer('/auth/logout', { method: 'POST' })

    await vi.waitFor(() => expect(pageReplace).toHaveBeenCalledWith(import.meta.env.BASE_URL))
    expect(networkFetch).not.toHaveBeenCalled()
  })

  it('renews the session as the recorded user, so the app opens signed in', async () => {
    const response = await fetchFromServer('/auth/refresh', { method: 'POST' })

    expect(await readAnswer(response)).toMatchObject({ status: 200, body: { user: recording.user } })
  })

  it('leaves a request for one of the page’s own files to the network', async () => {
    const response = await fetch(`${PAGE_ORIGIN}/assets/emoji.json`)

    expect(await response.text()).toBe('emoji data')
    expect(networkFetch).toHaveBeenCalledOnce()
  })
})
