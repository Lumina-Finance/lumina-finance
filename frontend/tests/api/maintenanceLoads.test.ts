/**
 * Covers the browser's limit on how often a refresh may ask the server during a maintenance: ten loads
 * a minute, counted in storage so it survives a refresh, and only for a browser that last saw the
 * maintenance screen, so refreshing a working app never shows one
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stubLocalStorage } from '@tests/utils/stubLocalStorage'
import { fetchFromServer } from '@/api/server'
import { beginPageLoad, getServerNotice, reportMaintenance } from '@/api/version'
import { MAINTENANCE_LOAD_LIMIT, MAINTENANCE_LOAD_WINDOW_MS } from '@/api/version/maintenanceLoads'

const STORAGE_KEY = 'lumina:maintenance_loads'

const fetchMock = vi.fn()
let storage: Map<string, string>
let now = Date.parse('2026-12-01T12:00:00Z')

function countedLoads(): number[] {
  return JSON.parse(storage.get(STORAGE_KEY) ?? '[]') as number[]
}

/** Loads the page the way a refresh does, `afterMs` after the last one */
function refresh(afterMs = 1_000) {
  now += afterMs
  vi.setSystemTime(now)
  beginPageLoad()
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  now += 10 * MAINTENANCE_LOAD_WINDOW_MS
  vi.setSystemTime(now)
  storage = stubLocalStorage()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  beginPageLoad()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a browser that has not seen the maintenance screen', () => {
  it('counts none of its loads, however often it refreshes', () => {
    for (let load = 0; load < 3 * MAINTENANCE_LOAD_LIMIT; load += 1) refresh(100)

    expect(storage.has(STORAGE_KEY)).toBe(false)
    expect(getServerNotice('1.0.0')).toBeNull()
  })
})

describe('a browser that has seen the maintenance screen', () => {
  beforeEach(() => {
    reportMaintenance()
  })

  it('counts each load after the one that saw it, and not that one', () => {
    expect(countedLoads()).toEqual([])

    refresh()
    refresh()

    expect(countedLoads()).toHaveLength(2)
  })

  it('asks the server on each of the first ten loads of a minute, and shows the screen without asking on the rest', async () => {
    for (let load = 1; load <= MAINTENANCE_LOAD_LIMIT; load += 1) {
      refresh()
      expect(getServerNotice('1.0.0')).toBeNull()
    }
    expect(countedLoads()).toHaveLength(MAINTENANCE_LOAD_LIMIT)

    refresh()
    expect(getServerNotice('1.0.0')).toBe('maintenance')
    refresh()
    expect(getServerNotice('1.0.0')).toBe('maintenance')

    await fetchFromServer('/accounts')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(countedLoads()).toHaveLength(MAINTENANCE_LOAD_LIMIT)
  })

  it('asks again once the minute has passed since the oldest counted load', () => {
    for (let load = 1; load <= MAINTENANCE_LOAD_LIMIT; load += 1) refresh()
    refresh()
    expect(getServerNotice('1.0.0')).toBe('maintenance')

    // The oldest counted load is the first refresh, ten loads before the one that was held
    refresh(MAINTENANCE_LOAD_WINDOW_MS - 10 * 1_000 - 1)
    expect(getServerNotice('1.0.0')).toBe('maintenance')

    refresh(2)
    expect(getServerNotice('1.0.0')).toBeNull()
  })

  it('forgets the count once the server answers, so a later maintenance starts a new one', async () => {
    refresh()
    fetchMock.mockResolvedValueOnce(new Response('[]', { status: 200 }))
    await fetchFromServer('/accounts')

    expect(storage.has(STORAGE_KEY)).toBe(false)

    for (let load = 0; load < 3 * MAINTENANCE_LOAD_LIMIT; load += 1) refresh(100)
    expect(getServerNotice('1.0.0')).toBeNull()
  })

  it('keeps the count when the maintenance still shows after the load', async () => {
    refresh()
    fetchMock.mockResolvedValueOnce(new Response('{"maintenance": true}', { status: 503 }))
    await fetchFromServer('/accounts')

    expect(countedLoads()).toHaveLength(1)
  })

  it('keeps the count when an answer lands after the maintenance was seen in the same load', async () => {
    // A load that was let through sends two requests at once, and the maintenance answer comes back
    // before the other's success
    refresh()
    let answerSecond: (response: Response) => void = () => undefined
    fetchMock.mockResolvedValueOnce(new Response('{"maintenance": true}', { status: 503 }))
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => (answerSecond = resolve)))
    const first = fetchFromServer('/accounts')
    const second = fetchFromServer('/budgets')
    await first
    answerSecond(new Response('[]', { status: 200 }))
    await second

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(storage.has(STORAGE_KEY)).toBe(true)
    expect(getServerNotice('1.0.0')).toBe('maintenance')
  })

  it('counts a load made exactly a minute after another as outside the minute', () => {
    for (let load = 1; load <= MAINTENANCE_LOAD_LIMIT; load += 1) refresh(0)
    refresh(0)
    expect(getServerNotice('1.0.0')).toBe('maintenance')

    refresh(MAINTENANCE_LOAD_WINDOW_MS)

    expect(getServerNotice('1.0.0')).toBeNull()
  })

  it('ignores a saved time from the future, such as one left by a clock set back', () => {
    storage.set(STORAGE_KEY, JSON.stringify(Array.from({ length: MAINTENANCE_LOAD_LIMIT }, () => now + 3_600_000)))

    refresh()

    expect(getServerNotice('1.0.0')).toBeNull()
    expect(countedLoads()).toEqual([now])
  })

  it.each([
    ['not JSON', 'oops'],
    ['not a list', '{"a": 1}'],
    ['a list of other things', '["x", null, -5]'],
  ])('starts a new count from a saved value that is %s', (_label, saved) => {
    storage.set(STORAGE_KEY, saved)

    refresh()

    expect(getServerNotice('1.0.0')).toBeNull()
    expect(countedLoads()).toEqual([now])
  })
})

describe('a browser that refuses storage', () => {
  it('asks the server on every load', () => {
    vi.stubGlobal('window', {
      get localStorage(): Storage {
        throw new DOMException('Access is denied', 'SecurityError')
      },
    })

    for (let load = 0; load < 3 * MAINTENANCE_LOAD_LIMIT; load += 1) {
      reportMaintenance()
      beginPageLoad()
      expect(getServerNotice('1.0.0')).toBeNull()
    }
  })
})
