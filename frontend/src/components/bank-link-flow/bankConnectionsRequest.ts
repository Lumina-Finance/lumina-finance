import type { NavigateFunction } from 'react-router'
import { BANK_CONNECTIONS_SETTINGS_PATH } from '@/components/bank-link-flow/constants'

/**
 * What a link to Settings, Bank connections wants opened over the page once it has scrolled there:
 * the modal to add a connection, the modal of one connection, where it is reconnected, or the table that
 * sets up one connection's accounts. A link from an account's bank link flow names the account, so a
 * connection made there returns to its flow
 */
export type BankConnectionsRequest = (
  { open: 'connect' } | { open: 'connection'; connectionId: string } | { open: 'setup'; connectionId: string }
) & {
  returnToAccountId?: string
}

const STATE_KEY = 'bankConnectionsRequest'

/**
 * Goes to Bank connections in Settings, asking for a modal there when a request is given. The bank's
 * return page asks to replace its own entry in the history, as returnToBankLink says
 */
export function openBankConnections(
  navigate: NavigateFunction,
  request?: BankConnectionsRequest,
  options?: { replace?: boolean },
) {
  const state = request ? { state: { [STATE_KEY]: request } } : undefined
  navigate(BANK_CONNECTIONS_SETTINGS_PATH, options?.replace ? { ...state, replace: true } : state)
}

/** The request a navigation carried in its router state, or null when it carried none or one it can't read */
export function readBankConnectionsRequest(state: unknown): BankConnectionsRequest | null {
  if (typeof state !== 'object' || state === null || !(STATE_KEY in state)) return null
  const request = (state as Record<string, unknown>)[STATE_KEY]
  if (typeof request !== 'object' || request === null) return null
  const { open, connectionId, returnToAccountId } = request as Record<string, unknown>
  const returnTo = typeof returnToAccountId === 'string' ? { returnToAccountId } : {}
  if (open === 'connect') return { open, ...returnTo }
  if ((open === 'connection' || open === 'setup') && typeof connectionId === 'string') {
    return { open, connectionId, ...returnTo }
  }
  return null
}

/**
 * What the account page reads on arrival to open its bank link flow over the page, chosen on a
 * connection when one is named. The account page's arrival state takes the same fields
 */
export type BankLinkArrival = { linkBank: true; linkConnectionId?: string }

/**
 * Goes back to the account a link flow sent to Settings, reopening its flow on the connection just made,
 * or at its first step when the bank added none. The bank's return page asks to replace its own entry in
 * the history, since going Back to it would send the bank's spent answer again
 */
export function returnToBankLink(
  navigate: NavigateFunction,
  accountId: string,
  connectionId: string | null,
  options?: { replace?: boolean },
) {
  const arrival: BankLinkArrival = connectionId
    ? { linkBank: true, linkConnectionId: connectionId }
    : { linkBank: true }
  navigate(`/accounts/${accountId}`, options?.replace ? { state: arrival, replace: true } : { state: arrival })
}
