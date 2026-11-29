/**
 * Tests the data source step names the QIF import for the one Quicken version it is checked against,
 * and flags it as beta beside the name like the other newer importers
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ImportSourceStep } from '@/pages/imports/sections/ImportSourceStep'
import { IMPORT_DATA_SOURCES, MIGRATE_DATA_SOURCES } from '@/pages/imports/utils/rememberedSource'

describe('ImportSourceStep', () => {
  it('shows the QIF import as Quicken 3.0 (QIF) with a Beta badge', () => {
    const markup = renderToStaticMarkup(
      <ImportSourceStep value="qif" sources={IMPORT_DATA_SOURCES} onChange={() => undefined} />,
    )

    expect(markup).toContain('Quicken 3.0 (QIF)')
    expect(markup).toContain('Beta')
  })

  it('shows no badge for the CSV import', () => {
    const markup = renderToStaticMarkup(
      <ImportSourceStep value="generic" sources={IMPORT_DATA_SOURCES} onChange={() => undefined} />,
    )

    expect(markup).not.toContain('Beta')
  })

  it('shows the migrate page opening on Firefly III with its Beta badge', () => {
    const markup = renderToStaticMarkup(
      <ImportSourceStep value="firefly" sources={MIGRATE_DATA_SOURCES} onChange={() => undefined} />,
    )

    expect(markup).toContain('Firefly III')
    expect(markup).toContain('Beta')
  })
})
