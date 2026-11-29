/**
 * Guards which words each page uses for the act itself: the Transactions import keeps "import",
 * and only the two migrators say "migrate", so a saved CSV import never reads as a migration
 */
import { describe, expect, it } from 'vitest'
import type { LastImport } from '@/api/import-runs'
import {
  getDataSourceWording,
  getFlowWording,
  getSavedImportWording,
  getUndoneWording,
  IMPORT_WORDING,
  MIGRATE_WORDING,
} from '@/pages/imports/utils/flowWording'
import { getImportUndoneMessage } from '@/pages/imports/utils/lastImport'

describe('the words each page uses', () => {
  it('says import on the import page and migrate on the migrate page', () => {
    expect(getFlowWording('import')).toBe(IMPORT_WORDING)
    expect(getFlowWording('migrate')).toBe(MIGRATE_WORDING)
  })

  it.each([
    ['firefly', MIGRATE_WORDING],
    ['actual', MIGRATE_WORDING],
    ['generic', IMPORT_WORDING],
    ['ofx', IMPORT_WORDING],
    ['qif', IMPORT_WORDING],
  ] as const)('gives a %s source its own words', (source, wording) => {
    expect(getDataSourceWording(source)).toBe(wording)
  })

  it.each([
    ['firefly', MIGRATE_WORDING],
    ['actual_budget', MIGRATE_WORDING],
    ['generic', IMPORT_WORDING],
    ['ofx', IMPORT_WORDING],
    ['qif', IMPORT_WORDING],
  ] as const)('words a saved %s import by where it came from', (source, wording) => {
    expect(getSavedImportWording(source as LastImport['source'])).toBe(wording)
  })
})

describe('the words an undo is announced in', () => {
  it('uses the words of the flow that was opened again', () => {
    expect(getUndoneWording(MIGRATE_WORDING, 'generic', IMPORT_WORDING)).toBe(MIGRATE_WORDING)
  })

  it('follows the undone import, not the page, where none was opened again', () => {
    expect(getUndoneWording(null, 'generic', MIGRATE_WORDING)).toBe(IMPORT_WORDING)
    expect(getUndoneWording(null, 'firefly', IMPORT_WORDING)).toBe(MIGRATE_WORDING)
    expect(getUndoneWording(null, 'actual_budget', IMPORT_WORDING)).toBe(MIGRATE_WORDING)
  })

  it("falls back to the page's words where the source is unknown", () => {
    expect(getUndoneWording(null, undefined, MIGRATE_WORDING)).toBe(MIGRATE_WORDING)
  })
})

describe('what the toast says after an undo', () => {
  it('keeps the import words by default', () => {
    expect(getImportUndoneMessage(false)).toBe('Import undone. Upload the files again to import them.')
    expect(getImportUndoneMessage(true)).toBe(
      'Import undone. Your files and answers are back, so you can change anything and import again.',
    )
  })

  it('says migration for a migration', () => {
    expect(getImportUndoneMessage(false, MIGRATE_WORDING)).toBe(
      'Migration undone. Upload the files again to migrate them.',
    )
    expect(getImportUndoneMessage(true, MIGRATE_WORDING)).toBe(
      'Migration undone. Your files and answers are back, so you can change anything and migrate again.',
    )
  })
})
