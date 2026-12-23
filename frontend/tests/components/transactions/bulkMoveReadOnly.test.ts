/**
 * Guards a bulk edit against accounts the server keeps read-only. A move writes each row to its new
 * account, so the Move to account dropdown offers no read-only account, and a selection on one, or a move
 * onto one, is held back before the request rather than refused by it
 */
import { describe, expect, it } from 'vitest'
import { getBulkEditBlockers, getBulkMoveOptions } from '@/components/transactions/bulk-edit/selection'
import type { TransactionListAccount } from '@/components/transactions/types/transactionList'
import { groceries, toSavings, untouched, writableAccounts } from '@tests/components/transactions/bulkEditFixtures'

const READ_ONLY = 'Records in USD are read-only. They can be archived or deleted'
const US_CARD: TransactionListAccount = {
  id: 'us_card',
  name: 'US card',
  account_type: 'credit_card',
  currency: 'CAD',
  can_write: true,
  group_id: null,
  read_only_reason: READ_ONLY,
}
const HOUSE: TransactionListAccount = {
  id: 'house',
  name: 'House',
  account_type: 'property',
  currency: 'CAD',
  can_write: true,
  group_id: null,
}
const ACCOUNTS = [...writableAccounts, US_CARD, HOUSE]

describe('a bulk move and read-only accounts', () => {
  it('lists no read-only account, and a property greyed out with its reason', () => {
    const options = getBulkMoveOptions(ACCOUNTS, ['CAD'])

    expect(options.map((option) => option.value)).toEqual(['chequing', 'savings', 'cash', 'house'])
    expect(options.filter((option) => option.disabled)).toEqual([
      { value: 'house', label: 'House', disabled: true, description: 'Only takes updates to its value' },
    ])
  })

  it('holds back a move onto a read-only account', () => {
    const blockers = getBulkEditBlockers([groceries], untouched({ accountId: 'us_card' }), undefined, ACCOUNTS)

    expect(blockers.unavailableOwnAccount).toEqual([groceries.id])
  })

  it("holds back a move onto a property, and lets a property's own rows be edited", () => {
    const moved = getBulkEditBlockers([groceries], untouched({ accountId: 'house' }), undefined, ACCOUNTS)
    const onHouse = getBulkEditBlockers([{ ...groceries, accountId: 'house' }], untouched(), undefined, ACCOUNTS)

    expect(moved.unavailableOwnAccount).toEqual([groceries.id])
    expect(onHouse.unavailableOwnAccount).toEqual([])
  })

  it('holds back a transfer whose own end moves onto a property, and not one already on it', () => {
    const fromHouse = untouched({
      endsAreOffered: true,
      transferFrom: { scope: 'tracked', accountId: 'house', currency: 'CAD' },
    })
    const moved = getBulkEditBlockers([toSavings], fromHouse, undefined, ACCOUNTS)
    const stays = getBulkEditBlockers([{ ...toSavings, accountId: 'house' }], fromHouse, undefined, ACCOUNTS)

    expect(moved.unavailableOwnAccount).toEqual([toSavings.id])
    expect(stays.unavailableOwnAccount).toEqual([])
  })

  it('holds back a row on a read-only account, whatever the edit', () => {
    const onCard = { ...groceries, accountId: 'us_card' }

    expect(getBulkEditBlockers([onCard], untouched(), undefined, ACCOUNTS).unavailableOwnAccount).toEqual([onCard.id])
  })

  it('lets a move between accounts that take writes through', () => {
    const blockers = getBulkEditBlockers([groceries], untouched({ accountId: 'savings' }), undefined, ACCOUNTS)

    expect(blockers.unavailableOwnAccount).toEqual([])
  })
})
