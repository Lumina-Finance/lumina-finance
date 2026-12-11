/**
 * Guards the motion between steps of the two-factor and passkey modals: a step asking to follow reduced motion
 * swaps at once instead, and one that does not keeps moving
 */
import { describe, expect, it } from 'vitest'
import { getStepTransitions } from '@/components/two-factor/stepMotion'

describe('step transitions', () => {
  it('swaps at once when the reader asks for less motion and the step respects it', () => {
    const transitions = getStepTransitions({
      respectsReducedMotion: true,
      prefersReducedMotion: true,
      easesHeight: true,
    })

    expect([transitions.height.duration, transitions.fadeOut.duration, transitions.fadeIn.duration]).toEqual([0, 0, 0])
  })

  it('keeps moving under reduced motion unless the step respects it', () => {
    const transitions = getStepTransitions({
      respectsReducedMotion: false,
      prefersReducedMotion: true,
      easesHeight: true,
    })

    expect(transitions.height.duration).toBeGreaterThan(0)
    expect(transitions.fadeOut.duration).toBeGreaterThan(0)
    expect(transitions.fadeIn.duration).toBeGreaterThan(0)
  })

  it('moves a step that respects reduced motion when the reader has not asked for less', () => {
    const transitions = getStepTransitions({
      respectsReducedMotion: true,
      prefersReducedMotion: false,
      easesHeight: true,
    })

    expect(transitions.height.duration).toBeGreaterThan(0)
  })

  it('holds the height still when only the step changes size by itself', () => {
    expect(
      getStepTransitions({ respectsReducedMotion: false, prefersReducedMotion: false, easesHeight: false }).height
        .duration,
    ).toBe(0)
  })
})
