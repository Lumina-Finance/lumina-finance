/**
 * Tests the motion the account list regroups with, so changing the grouping glides the rows and swaps at once
 * for a user who prefers reduced motion
 */
import { describe, expect, it } from 'vitest'
import { getRegroupTransition } from '@/pages/accounts/components/regroupMotion'

describe('regrouping motion', () => {
  it('glides, and swaps at once when the user prefers reduced motion', () => {
    expect(getRegroupTransition(false).duration).toBeGreaterThan(0)
    expect(getRegroupTransition(null).duration).toBeGreaterThan(0)
    expect(getRegroupTransition(true)).toEqual({ duration: 0 })
  })
})
