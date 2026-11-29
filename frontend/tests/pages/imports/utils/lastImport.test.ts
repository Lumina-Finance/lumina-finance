/**
 * Tests the undo confirmation's claims about an import
 *
 * These tests catch regressions where the confirmation misstates how many transactions or created
 * records go, or names the wrong file
 */
import { describe, expect, it } from 'vitest'
import type { LastImport } from '@/api/import-runs'
import {
  chooseImportUndoOutcome,
  describeUndoDeletion,
  formatImportedTransactions,
} from '@/pages/imports/utils/lastImport'

function entry(overrides: Partial<LastImport> = {}): LastImport {
  return {
    id: 'run-1',
    source: 'generic',
    file_name: 'everyday-test.csv',
    committed_at: '2026-10-04T12:00:00Z',
    undo_until: '2026-10-07T12:00:00Z',
    transaction_count: 240,
    waiting_count: 0,
    account_count: 0,
    category_count: 0,
    merchant_count: 0,
    tag_count: 0,
    budget_count: 0,
    ...overrides,
  }
}

describe('what undoing an import does to an importer', () => {
  it('opens the importer that saved the undone import, finished or not', () => {
    expect(chooseImportUndoOutcome({ committedRunId: 'run-1', isFinished: true, undoneRunId: 'run-1' })).toBe('reopen')
  })

  it('empties a finished importer that saved another import, such as one from an earlier visit', () => {
    expect(chooseImportUndoOutcome({ committedRunId: 'run-0', isFinished: true, undoneRunId: 'run-1' })).toBe('reset')
  })

  it('leaves an importer still being filled in alone', () => {
    expect(chooseImportUndoOutcome({ committedRunId: null, isFinished: false, undoneRunId: 'run-1' })).toBe('keep')
  })
})

describe('what undoing an import deletes', () => {
  it.each([
    [{}, 'This deletes everything everyday-test.csv added: 240 transactions.'],
    [
      { account_count: 1, category_count: 3, merchant_count: 2 },
      'This deletes everything everyday-test.csv added: 240 transactions, 1 account, 3 categories and 2 merchants.',
    ],
    [
      { transaction_count: 1, file_name: null, tag_count: 1, budget_count: 2 },
      'This deletes everything this import added: 1 transaction, 1 tag and 2 budgets.',
    ],
  ])('lists every count for %o', (overrides, sentence) => {
    expect(describeUndoDeletion(entry(overrides))).toBe(sentence)
  })

  it('says migration for what a Firefly III migration added, and keeps import for a CSV file', () => {
    expect(describeUndoDeletion(entry({ source: 'firefly', file_name: null }))).toBe(
      'This deletes everything this migration added: 240 transactions.',
    )
    expect(describeUndoDeletion(entry({ source: 'generic', file_name: null }))).toBe(
      'This deletes everything this import added: 240 transactions.',
    )
  })
})

describe('counting what an import wrote and what of it waits for review', () => {
  it('counts the transactions written when none wait', () => {
    expect(formatImportedTransactions(entry({ transaction_count: 240, waiting_count: 0 }))).toBe('240 transactions')
  })

  it('says only that they wait when none were written, and both when some were', () => {
    expect(formatImportedTransactions(entry({ transaction_count: 0, waiting_count: 1 }))).toBe(
      '1 transaction waiting for review',
    )
    expect(formatImportedTransactions(entry({ transaction_count: 4, waiting_count: 2 }))).toBe(
      '4 transactions, 2 transactions waiting for review',
    )
  })

  it('names the waiting rows among what undoing the import deletes', () => {
    expect(describeUndoDeletion(entry({ transaction_count: 0, waiting_count: 5 }))).toContain(
      '5 transactions waiting for review',
    )
  })
})
