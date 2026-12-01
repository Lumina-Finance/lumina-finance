/**
 * Tests the notes an OFX or QIF import's preview shows, so they match the notes the save keeps
 *
 * These tests catch a preview showing a memo longer than a transaction holds in full while the save
 * cuts it, so the preview and the finished import would disagree about what was kept
 */
import { describe, expect, it } from 'vitest'
import type { AccountsOverview } from '@/api/accounts'
import type { Category } from '@/api/categories'
import type { Currency } from '@/api/currency'
import { TRANSACTION_NOTES_MAX_LENGTH } from '@/api/transactions'
import { buildOfxPreviewRows } from '@/pages/imports/ofx/utils/preview'
import { readOfxFile } from '@/pages/imports/ofx/utils/readFile'
import { buildSgmlOfx, toOfxFile } from './fixtures'

const CURRENCIES = [{ id: 'CAD', name: 'Canadian dollar', symbol: '$', minor_unit_exponent: 2 }] as Currency[]
const CHEQUING = {
  id: 'chequing',
  name: 'Chequing',
  currency: 'CAD',
  can_write: true,
  is_archived: false,
  group_id: null,
} as AccountsOverview
const MISCELLANEOUS = {
  id: 'misc',
  name: 'Miscellaneous',
  kind: 'expense',
  is_system: true,
  group_id: null,
} as Category

describe('the notes an OFX import preview shows', () => {
  it('are the first characters a transaction holds when the memo is longer', async () => {
    const result = await readOfxFile(
      toOfxFile(
        buildSgmlOfx([
          {
            transactions: [
              {
                posted: '20240115',
                amount: '-12.50',
                fitId: 'A1',
                name: 'Corner Cafe',
                memo: 'm'.repeat(TRANSACTION_NOTES_MAX_LENGTH + 5),
              },
            ],
          },
        ]),
      ),
    )
    if (result.status !== 'read') throw new Error(result.reason)
    const [statement] = result.file.statements

    const rows = buildOfxPreviewRows(
      result.file,
      {
        accountMappings: { [statement.id]: CHEQUING.id },
        accountCreateDetails: {},
        accountById: new Map([[CHEQUING.id, CHEQUING]]),
        institutionById: new Map(),
        categories: [MISCELLANEOUS],
        currencies: CURRENCIES,
        skippedRowIds: new Set(),
      },
      10,
    )

    expect(rows.map((row) => row.transaction.notes)).toEqual(['m'.repeat(TRANSACTION_NOTES_MAX_LENGTH)])
  })
})
