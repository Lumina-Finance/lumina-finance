/**
 * Tests what an import says of an account its rows can't be written to, so the sentence names the reason the
 * account was refused for
 */
import { expect, it } from 'vitest'
import { getImportReadOnlyAccountMappingError } from '@/pages/imports/constants'
import { createAccount } from '@tests/components/transactions/transaction-modal/utils/fixtures'

it.each([
  ['a property', { account_type: 'property' }, "Choose an account for Main that isn't a property or vehicle."],
  ['a vehicle', { account_type: 'vehicle' }, "Choose an account for Main that isn't a property or vehicle."],
  [
    'an archived property',
    { account_type: 'property', is_archived: true },
    'Choose an account for Main that is not archived.',
  ],
  ['an account only read', { can_write: false }, 'Choose an account for Main that you can write to.'],
] as const)('asks for another account in place of %s', (_, overrides, message) => {
  expect(getImportReadOnlyAccountMappingError('Main', createAccount(overrides))).toBe(message)
})
