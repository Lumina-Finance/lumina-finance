/**
 * Covers when the app reads a user's review items
 *
 * These tests catch a user with no link and no provider never seeing the rows of an imported file that
 * wait for review, and a user with nothing waiting and nothing to link through reading the list anyway
 */
import { describe, expect, it } from 'vitest'
import { readsBankItems } from '@/api/bank-sync'
import { createProviders } from '@tests/components/bank-link-flow/fixtures'

describe('readsBankItems', () => {
  it('reads for a user with no link, no provider and an item waiting', () => {
    const providers = { ...createProviders(), may_link: false, providers: [], has_waiting_items: true }

    expect(readsBankItems(0, providers)).toBe(true)
  })

  it('does not read for a user with no link, no provider and nothing waiting', () => {
    const providers = { ...createProviders(), may_link: false, providers: [], has_waiting_items: false }

    expect(readsBankItems(0, providers)).toBe(false)
  })

  it('does not read before the links and the providers are read', () => {
    expect(readsBankItems(undefined, undefined)).toBe(false)
  })

  it('reads for a user with a link', () => {
    expect(readsBankItems(1, undefined)).toBe(true)
  })
})
