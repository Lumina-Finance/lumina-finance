/**
 * Why every bank action is held back: the account needs two-factor sign-in, or no bank sync worker has
 * checked in. Two-factor sign-in wins when both apply, since only it is the user's to fix
 */
import { describe, expect, it } from 'vitest'
import { findBankSyncHoldReason, isBankSyncHoldReason } from '@/components/bank-link-flow/hold'
import { createProviders } from './fixtures'

const TWO_FACTOR = 'Please set up two-factor sign-in to use bank sync.'

describe('findBankSyncHoldReason', () => {
  it.each([
    [
      'an account that needs two-factor sign-in on a running server',
      { two_factor_required: true, sync_running: true },
      TWO_FACTOR,
    ],
    [
      'an account that needs two-factor sign-in on a server with no worker',
      { two_factor_required: true, sync_running: false },
      TWO_FACTOR,
    ],
    [
      'an account with two-factor sign-in on a running server',
      { two_factor_required: false, sync_running: true },
      null,
    ],
  ])('gives %s the reason the user can act on, or none', (_name, overrides, expected) => {
    expect(findBankSyncHoldReason({ ...createProviders(), ...overrides })).toBe(expected)
  })

  it('holds nothing back while the providers are still unread', () => {
    expect(findBankSyncHoldReason(undefined)).toBeNull()
  })

  it('names the missing worker for an account with two-factor sign-in', () => {
    const reason = findBankSyncHoldReason({ ...createProviders(), two_factor_required: false, sync_running: false })

    expect(reason).not.toBeNull()
    expect(reason).not.toBe(TWO_FACTOR)
    expect(isBankSyncHoldReason(reason)).toBe(true)
  })
})

describe('isBankSyncHoldReason', () => {
  it('reads the two-factor reason as one that holds every bank action, and any other reason as its own', () => {
    expect([TWO_FACTOR, 'This account is archived', null].map(isBankSyncHoldReason)).toEqual([true, false, false])
  })
})
