/**
 * Tests which accounts the runway setting offers, so a house or a car is never counted as money to live on
 */
import { expect, it } from 'vitest'
import { getSelectableRunwayAccounts } from '@/pages/settings/hooks/useRunwaySettingsForm'
import { createAccount } from '@tests/components/transactions/transaction-modal/utils/fixtures'

it('offers unarchived asset accounts that hold money', () => {
  const accounts = [
    createAccount({ id: 'chequing' }),
    createAccount({ id: 'old', is_archived: true }),
    createAccount({ id: 'card', account_type: 'credit_card', account_kind: 'revolving' }),
    createAccount({ id: 'house', account_type: 'property' }),
    createAccount({ id: 'car', account_type: 'vehicle' }),
  ]

  expect(getSelectableRunwayAccounts(accounts).map(({ id }) => id)).toEqual(['chequing'])
  expect(getSelectableRunwayAccounts(undefined)).toEqual([])
})
