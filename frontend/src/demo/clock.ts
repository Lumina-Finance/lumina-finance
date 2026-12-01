/**
 * Moves the page's clock to the recording's instant, still ticking from there
 *
 * The screens put today's date into what they ask for, and the recording holds the answers for the
 * day it was made, so the demo's today has to be that day. The instant is a fixed moment rather than
 * a local time, so a visitor in any timezone lands on the same day in the demo user's own timezone.
 * Only `Date` moves: timers keep real time, so the app's loading and animations run as they would
 */
export function pinClock(instant: string): void {
  const pinned = Date.parse(instant)
  if (Number.isNaN(pinned)) throw new Error(`The demo's recording has an unreadable instant, ${instant}`)

  const RealDate = Date
  const offsetMs = pinned - RealDate.now()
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

  window.Date = DemoDate as DateConstructor
}
