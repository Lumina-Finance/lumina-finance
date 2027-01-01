/**
 * Covers the request a link to Settings, Bank connections carries in router state: what it reads back,
 * and that anything else in the state, from another kind of navigation, asks for nothing
 *
 * These tests catch a request read back as a different modal, a connection request with no id opening
 * something, unrelated state taken for a request, the account to return to lost or taken from a value
 * that isn't an id, and the return opening the account without its link flow or on another connection
 */
import { describe, expect, it, vi } from 'vitest'
import {
  openBankConnections,
  readBankConnectionsRequest,
  returnToBankLink,
} from '@/components/bank-link-flow/bankConnectionsRequest'
import { BANK_CONNECTIONS_SETTINGS_PATH } from '@/components/bank-link-flow/constants'

describe('the bank connections request', () => {
  it('goes to the one path, carrying the request in router state only when there is one', () => {
    const navigate = vi.fn()

    openBankConnections(navigate, { open: 'connect' })
    openBankConnections(navigate)

    expect(navigate).toHaveBeenNthCalledWith(1, BANK_CONNECTIONS_SETTINGS_PATH, {
      state: { bankConnectionsRequest: { open: 'connect' } },
    })
    expect(navigate).toHaveBeenNthCalledWith(2, BANK_CONNECTIONS_SETTINGS_PATH, undefined)
  })

  it('reads back what was sent', () => {
    const navigate = vi.fn()
    openBankConnections(navigate, { open: 'connection', connectionId: 'conn-1' })

    expect(readBankConnectionsRequest(navigate.mock.calls[0][1].state)).toEqual({
      open: 'connection',
      connectionId: 'conn-1',
    })
    expect(readBankConnectionsRequest({ bankConnectionsRequest: { open: 'connect' } })).toEqual({ open: 'connect' })
  })

  it("asks for a connection's set up table, replacing the return page's history entry when told to", () => {
    const navigate = vi.fn()
    openBankConnections(navigate, { open: 'setup', connectionId: 'conn-1' }, { replace: true })

    const [path, options] = navigate.mock.calls[0]
    expect(path).toBe(BANK_CONNECTIONS_SETTINGS_PATH)
    expect(options.replace).toBe(true)
    expect(readBankConnectionsRequest(options.state)).toEqual({ open: 'setup', connectionId: 'conn-1' })
    expect(readBankConnectionsRequest({ bankConnectionsRequest: { open: 'setup' } })).toBeNull()
  })

  it('reads back the account to return to, and drops one that is not an id', () => {
    expect(
      readBankConnectionsRequest({ bankConnectionsRequest: { open: 'connect', returnToAccountId: 'account-1' } }),
    ).toEqual({ open: 'connect', returnToAccountId: 'account-1' })
    expect(readBankConnectionsRequest({ bankConnectionsRequest: { open: 'connect', returnToAccountId: 7 } })).toEqual({
      open: 'connect',
    })
  })

  it("returns to the account's page with its link flow to open on the connection just made", () => {
    const navigate = vi.fn()
    returnToBankLink(navigate, 'account-1', 'conn-2')

    expect(navigate).toHaveBeenCalledWith('/accounts/account-1', {
      state: { linkBank: true, linkConnectionId: 'conn-2' },
    })
  })

  it("replaces the return page's own history entry when asked, so Back never reaches a spent bank return", () => {
    const navigate = vi.fn()
    returnToBankLink(navigate, 'account-1', 'conn-2', { replace: true })

    expect(navigate).toHaveBeenCalledWith('/accounts/account-1', {
      state: { linkBank: true, linkConnectionId: 'conn-2' },
      replace: true,
    })
  })

  it("returns to the account's link flow without a connection when the bank added none", () => {
    const navigate = vi.fn()
    returnToBankLink(navigate, 'account-1', null, { replace: true })

    expect(navigate).toHaveBeenCalledWith('/accounts/account-1', { state: { linkBank: true }, replace: true })
  })

  it('reads nothing from state that is not a request', () => {
    expect(readBankConnectionsRequest(null)).toBeNull()
    expect(readBankConnectionsRequest(undefined)).toBeNull()
    expect(readBankConnectionsRequest({ from: '/imports' })).toBeNull()
    expect(readBankConnectionsRequest({ bankConnectionsRequest: { open: 'connection' } })).toBeNull()
    expect(readBankConnectionsRequest({ bankConnectionsRequest: { open: 'elsewhere' } })).toBeNull()
    expect(readBankConnectionsRequest({ bankConnectionsRequest: 'connect' })).toBeNull()
  })
})
