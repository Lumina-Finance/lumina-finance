/**
 * Tests the data source options each page offers, so the import page never lists a migrator and the
 * migrate page never lists an importer
 */
import { describe, expect, it } from 'vitest'
import { getDataSourceOptions } from '@/pages/imports/utils/dataSourceOptions'
import { IMPORT_DATA_SOURCES, MIGRATE_DATA_SOURCES } from '@/pages/imports/utils/rememberedSource'

describe('getDataSourceOptions', () => {
  it('offers CSV, OFX/QFX and Quicken 3.0 (QIF) on the import page, and neither migrator', () => {
    expect(getDataSourceOptions(IMPORT_DATA_SOURCES).map((option) => option.label)).toEqual([
      'CSV',
      'OFX/QFX',
      'Quicken 3.0 (QIF)',
    ])
  })

  it('offers Firefly III and Actual Budget on the migrate page, and no importer', () => {
    expect(getDataSourceOptions(MIGRATE_DATA_SOURCES).map((option) => option.label)).toEqual([
      'Firefly III',
      'Actual Budget',
    ])
  })

  it('keeps the options in their own order whatever order the sources are listed in', () => {
    expect(getDataSourceOptions(['actual', 'firefly']).map((option) => option.label)).toEqual([
      'Firefly III',
      'Actual Budget',
    ])
  })

  it('flags the newer sources as beta and leaves CSV and OFX/QFX without a badge', () => {
    const badges = Object.fromEntries(
      getDataSourceOptions([...IMPORT_DATA_SOURCES, ...MIGRATE_DATA_SOURCES]).map((option) => [
        option.label,
        option.badge,
      ]),
    )

    expect(badges).toEqual({
      CSV: undefined,
      'OFX/QFX': undefined,
      'Quicken 3.0 (QIF)': 'Beta',
      'Firefly III': 'Beta',
      'Actual Budget': 'Beta',
    })
  })
})
