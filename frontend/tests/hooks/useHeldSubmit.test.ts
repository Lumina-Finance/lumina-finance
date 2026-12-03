/**
 * Tests that a modal's action held off for a reason of its own shows that reason from the start and lets
 * no press through, and that it leaves the form's own refusal alone while nothing holds it
 */
import { describe, expect, it, vi } from 'vitest'
import { useHeldSubmit } from '@/hooks/useRefusedSubmit'

function refusalWith(guard: () => boolean, blockedReason?: string) {
  return { errors: {}, blockedReason, guard, touch: () => {}, reset: () => {}, markRefused: () => {} }
}

describe('a modal action held off for a reason of its own', () => {
  it("shows the reason before any press and lets no press through, leaving the form's guard unasked", () => {
    const guard = vi.fn(() => true)
    const held = useHeldSubmit(refusalWith(guard), 'Adding is paused')

    expect(held.blockedReason).toBe('Adding is paused')
    expect(held.guard()).toBe(false)
    expect(guard).not.toHaveBeenCalled()
  })

  it("leaves the form's own refusal and guard alone while nothing holds it", () => {
    const guard = vi.fn(() => true)
    const held = useHeldSubmit(refusalWith(guard, 'Enter an amount'), undefined)

    expect(held.blockedReason).toBe('Enter an amount')
    expect(held.guard()).toBe(true)
    expect(guard).toHaveBeenCalledOnce()
  })
})
