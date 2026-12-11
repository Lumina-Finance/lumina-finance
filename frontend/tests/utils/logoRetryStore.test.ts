/**
 * Guards the logo retry rules: a logo that failed to load is drawn again when asked to, a hard failure is
 * attempted only a few times, a failure while offline does not count against a logo, a row that mounts
 * right after a failure leaves it alone, and a logo that loads as small as the icon service's stand-in
 * globe is dropped for good
 */
import { describe, expect, it, vi } from 'vitest'
import {
  createLogoRetryStore,
  LOGO_RETRY_DELAY_MS,
  MAX_LOGO_FAILURES,
  MAX_STAND_IN_LOGO_WIDTH,
} from '@/utils/logoRetryStore'

const LOGO = 'https://logos.example/bank.png'
const OTHER_LOGO = 'https://logos.example/other.png'

function createStore(online = true) {
  const clock = { online, time: 0 }
  const store = createLogoRetryStore(
    () => clock.online,
    () => clock.time,
  )
  return { store, clock }
}

describe('logo retry store', () => {
  it('keeps a failed logo dropped until the connection or page asks for a retry, then draws it again', () => {
    const { store } = createStore()

    store.fail(LOGO)
    expect(store.isDropped(LOGO)).toBe(true)

    store.retryAll()
    expect(store.isDropped(LOGO)).toBe(false)
  })

  it('retries every dropped logo at once, and tells its listeners only when one came back', () => {
    const { store } = createStore()
    const listener = vi.fn()
    store.subscribe(listener)

    store.retryAll()
    expect(listener).not.toHaveBeenCalled()

    store.fail(LOGO)
    store.fail(OTHER_LOGO)
    listener.mockClear()
    store.retryAll()

    expect(listener).toHaveBeenCalledOnce()
    expect(store.isDropped(LOGO)).toBe(false)
    expect(store.isDropped(OTHER_LOGO)).toBe(false)
  })

  it('leaves a logo that just failed alone when a row mounts, and draws it again once the delay has passed', () => {
    const { store, clock } = createStore()

    store.fail(LOGO)
    clock.time = LOGO_RETRY_DELAY_MS - 1
    store.retry(LOGO)
    expect(store.isDropped(LOGO)).toBe(true)

    clock.time = LOGO_RETRY_DELAY_MS
    store.retry(LOGO)
    expect(store.isDropped(LOGO)).toBe(false)
  })

  it('counts several rows failing on the same load as one failure', () => {
    const { store } = createStore()

    for (let row = 0; row < MAX_LOGO_FAILURES + 2; row += 1) store.fail(LOGO)
    store.retryAll()

    expect(store.isDropped(LOGO)).toBe(false)
  })

  it('stops retrying a logo that has failed the most times it may', () => {
    const { store, clock } = createStore()

    for (let attempt = 0; attempt < MAX_LOGO_FAILURES; attempt += 1) {
      expect(store.isDropped(LOGO)).toBe(false)
      store.fail(LOGO)
      store.retryAll()
    }
    clock.time = LOGO_RETRY_DELAY_MS * 2
    store.retry(LOGO)
    store.retryAll()

    expect(store.isDropped(LOGO)).toBe(true)
  })

  it('does not count a failure while offline, so a logo is still retried when the connection returns', () => {
    const { store, clock } = createStore(false)

    for (let attempt = 0; attempt < MAX_LOGO_FAILURES + 2; attempt += 1) {
      store.fail(LOGO)
      store.retryAll()
    }
    clock.online = true
    store.fail(LOGO)
    store.retryAll()

    expect(store.isDropped(LOGO)).toBe(false)
  })

  it('drops a logo that loads as small as the icon service stand-in globe, and keeps one a pixel wider', () => {
    const { store } = createStore()
    const listener = vi.fn()
    store.subscribe(listener)

    store.load(LOGO, MAX_STAND_IN_LOGO_WIDTH + 1)
    expect(store.isDropped(LOGO), 'a logo wider than the globe is drawn').toBe(false)
    expect(listener).not.toHaveBeenCalled()

    store.load(LOGO, MAX_STAND_IN_LOGO_WIDTH)
    expect(store.isDropped(LOGO), 'a logo as wide as the globe is dropped').toBe(true)
    store.load(OTHER_LOGO, 1)
    expect(store.isDropped(OTHER_LOGO), 'a logo smaller than the globe is dropped').toBe(true)
  })

  it('draws a logo whose browser reports no width, as for an SVG', () => {
    const { store } = createStore()

    store.load(LOGO, 0)

    expect(store.isDropped(LOGO)).toBe(false)
  })

  it('never draws the stand-in globe again, whatever asks for a retry, and tells its listeners once', () => {
    const { store, clock } = createStore()
    const listener = vi.fn()
    store.subscribe(listener)

    // Every row drawing the logo loads the same globe, and only the first is news
    for (let row = 0; row < 3; row += 1) store.load(LOGO, MAX_STAND_IN_LOGO_WIDTH)
    expect(listener).toHaveBeenCalledOnce()

    clock.time = LOGO_RETRY_DELAY_MS * 2
    store.retry(LOGO)
    store.retryAll()

    expect(store.isDropped(LOGO)).toBe(true)
  })

  it('drops a logo that loads as the stand-in globe even after it failed to load once', () => {
    const { store } = createStore()

    store.fail(LOGO)
    store.retryAll()
    store.load(LOGO, MAX_STAND_IN_LOGO_WIDTH)
    store.retryAll()

    expect(store.isDropped(LOGO)).toBe(true)
  })

  it('forgets earlier failures once the logo loads', () => {
    const { store } = createStore()

    for (let attempt = 0; attempt < MAX_LOGO_FAILURES - 1; attempt += 1) {
      store.fail(LOGO)
      store.retryAll()
    }
    store.load(LOGO, MAX_STAND_IN_LOGO_WIDTH + 1)
    store.fail(LOGO)
    store.retryAll()
    store.fail(LOGO)
    store.retryAll()

    expect(store.isDropped(LOGO)).toBe(false)
  })
})
