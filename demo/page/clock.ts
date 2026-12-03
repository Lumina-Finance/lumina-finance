/**
 * How far the demo's clock runs ahead of, or behind, the real one: from now to midday UTC on the
 * demo's day
 *
 * The data ends on that day, so the demo's today has to be it. Midday UTC is the same calendar day in
 * the demo user's own timezone and nearly every visitor's
 */
export function clockOffsetFor(day: string): number {
  const pinned = Date.parse(`${day}T12:00:00Z`)
  if (Number.isNaN(pinned)) throw new Error(`The demo's day, ${day}, isn't a date`)
  return pinned - Date.now()
}

/**
 * Moves this page's or worker's clock by the given offset, still ticking from there
 *
 * Only `Date` moves: timers keep real time, so loading and animations run as they would. The page and
 * its server's worker get the same offset, so they agree on the time to the millisecond, and the
 * database and Python in the worker read this clock too
 */
export function pinClock(offsetMs: number): void {
  const RealDate = Date
  const realNow = RealDate.now.bind(RealDate)

  class DemoDate extends RealDate {
    constructor(...args: ConstructorParameters<typeof Date> | []) {
      if (args.length === 0) super(realNow() + offsetMs)
      else super(...(args as ConstructorParameters<typeof Date>))
    }

    static now(): number {
      return realNow() + offsetMs
    }
  }

  globalThis.Date = DemoDate as DateConstructor
}
