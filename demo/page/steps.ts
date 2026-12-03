import { START_STEPS, type StartStep } from './protocol'

/**
 * Passes on each start step only when it is further along than the last one passed, since the
 * database and Python load side by side and finish in either order. The loading screen's bar then only
 * grows
 */
export function forwardOnly(send: (step: StartStep) => void): (step: StartStep) => void {
  let reached = -1
  return (step) => {
    const index = START_STEPS.indexOf(step)
    if (index <= reached) return
    reached = index
    send(step)
  }
}
