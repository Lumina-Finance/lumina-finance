/**
 * Tests what the Actual Budget preview shows for rows whose notes the import cuts: they are listed apart
 * as rows worth a look, with how long each note is, and nothing is listed where none is cut
 */
import { createElement } from 'react'
import { renderWithProfile } from '@tests/hooks/readOnlyFixtures'
import { describe, expect, it } from 'vitest'
import { TRANSACTION_NOTES_MAX_LENGTH } from '@/api/transactions'
import { getRowNoteCutReason } from '@/pages/imports/constants'
import { ActualPreviewStep } from '@/pages/imports/actual/sections'
import type { ActualSkippedRow } from '@/pages/imports/actual/types'
import { MIGRATE_WORDING } from '@/pages/imports/utils/flowWording'

const CUT_ROW: ActualSkippedRow = {
  transactionId: 'wordy',
  date: '2026-09-25',
  accountName: 'Chequing',
  amount: -100,
  merchantName: 'Wordy Merchant',
  categoryName: null,
  notes: 'n'.repeat(TRANSACTION_NOTES_MAX_LENGTH + 1),
  reason: getRowNoteCutReason(TRANSACTION_NOTES_MAX_LENGTH + 1, MIGRATE_WORDING),
}

function renderPreview(cutNoteRows: ActualSkippedRow[]) {
  return renderWithProfile(
    createElement(ActualPreviewStep, {
      budget: null,
      importEstimate: { rowCount: 1, transactionEstimate: 1 },
      previewGroups: [],
      predictedSkippedRows: [],
      completedImport: null,
      newAccountCount: 0,
      newCategoryCount: 0,
      importBuild: { errors: [], cutNoteRows },
      importError: null,
      importErrorLang: undefined,
      importResult: null,
      canCommitImport: true,
      handleCommitImport: () => undefined,
    } as unknown as Parameters<typeof ActualPreviewStep>[0]),
  )
}

describe('the Actual Budget preview', () => {
  it('lists a row whose note is cut as a row worth a look, saying how long the note is', () => {
    const preview = renderPreview([CUT_ROW])

    expect(preview).toContain('1 row worth a look')
    expect(preview).toContain('Wordy Merchant')
    expect(preview).toContain(`The note is ${(TRANSACTION_NOTES_MAX_LENGTH + 1).toLocaleString()} characters`)
    expect(preview).toContain('so the migration keeps only its first 500 characters')
  })

  it('lists no row worth a look where no note is cut', () => {
    expect(renderPreview([])).not.toContain('worth a look')
  })
})
