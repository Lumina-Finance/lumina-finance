/**
 * Covers the demo's small helpers: the clock that puts the visitor on the data's last day, the logo
 * check that keeps logo requests inside the page, and the hand-off of emails to the notices. The
 * hand-off keeps an email the server sends before the notices are on the page
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clockOffsetFor, pinClock } from '@/demo/clock'
import type { ShownEmail } from '@/demo/bridge'

const PAGE_ORIGIN = 'http://demo.test'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('clockOffsetFor', () => {
  it('moves the clock to midday UTC on the demo’s day, ahead or behind', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-01T08:30:00Z') })

    expect(clockOffsetFor('2026-11-15')).toBe(Date.parse('2026-11-15T12:00:00Z') - Date.parse('2026-12-01T08:30:00Z'))
    expect(clockOffsetFor('2027-01-15')).toBeGreaterThan(0)
  })

  it('refuses a day that is not a date', () => {
    expect(() => clockOffsetFor('the 15th')).toThrow("The demo's day, the 15th, isn't a date")
  })
})

describe('pinClock', () => {
  it('puts now on the demo’s day and leaves a given date alone', () => {
    const RealDate = Date
    vi.stubGlobal('Date', RealDate)
    const offset = clockOffsetFor('2026-11-15')

    pinClock(offset)

    expect(new Date().toISOString().slice(0, 10)).toBe('2026-11-15')
    expect(Date.now() - (RealDate.now() + offset)).toBeLessThan(1_000)
    expect(new Date('2020-01-02T00:00:00Z').toISOString()).toBe('2020-01-02T00:00:00.000Z')
  })
})

describe('canDrawLogo', () => {
  beforeEach(() => {
    vi.stubGlobal('location', { origin: PAGE_ORIGIN })
    // The demo build always serves its API under /api on the page's own address
    vi.stubEnv('VITE_API_URL', '/api')
    vi.resetModules()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it.each([
    ['a logo from another site', 'https://favicon.example/bank.png', false],
    ['a logo the server would serve', '/api/logos/1', false],
    ['one of the page’s own files', '/assets/bank.png', true],
    ['one of the page’s own files by its full address', `${PAGE_ORIGIN}/assets/bank.png`, true],
  ])('%s: %s', async (_case, src, expected) => {
    const { canDrawLogo } = await import('@/demo/logoSource')

    expect(canDrawLogo(src)).toBe(expected)
  })
})

describe('the email hand-off', () => {
  const email = (subject: string): ShownEmail => ({ type: 'email', recipient: 'demo@example.com', subject, text: '' })

  // Each test loads the module afresh, since it keeps the waiting emails between calls
  async function loadEmails() {
    vi.resetModules()
    return import('@/demo/emails')
  }

  it('keeps an email sent before the notices listen, and gives it to them first', async () => {
    const { listenForEmails, showEmail } = await loadEmails()
    showEmail(email('Confirm your email'))
    const shown: string[] = []

    listenForEmails((sent) => shown.push(sent.subject))
    showEmail(email('Your password changed'))

    expect(shown).toEqual(['Confirm your email', 'Your password changed'])
  })

  it('stops giving emails to a listener once it stops, and keeps them for the next', async () => {
    const { listenForEmails, showEmail } = await loadEmails()
    const first: string[] = []
    const stop = listenForEmails((sent) => first.push(sent.subject))
    stop()
    showEmail(email('Confirm your email'))
    const second: string[] = []

    listenForEmails((sent) => second.push(sent.subject))

    expect(first).toEqual([])
    expect(second).toEqual(['Confirm your email'])
  })
})
