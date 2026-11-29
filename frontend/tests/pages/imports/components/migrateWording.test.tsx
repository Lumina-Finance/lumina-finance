/**
 * Tests that the parts both pages share read the migrate page's words inside it, and the import
 * page's everywhere else, so a CSV import never says migration and a migration never says import
 */
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ImportCommitFooter, ImportProgressOverlay } from '@/pages/imports/components'
import { ImportCategoryMatchingLayout } from '@/pages/imports/sections'
import { FlowWordingContext, MIGRATE_WORDING } from '@/pages/imports/utils/flowWording'

function footer() {
  return <ImportCommitFooter importError={null} canCommit imported={false} onCommit={() => {}} className="" />
}

function overlay() {
  return (
    <ImportProgressOverlay
      error="Nothing was added to your ledger."
      onScreen
      returnFocusTo={null}
      returnFocusFallbackRef={{ current: null }}
      onDone={() => {}}
      onReturnToImport={() => {}}
      phase="error"
      steps={undefined}
      summary=""
    />
  )
}

function renderOnMigratePage(node: ReactNode) {
  return renderToStaticMarkup(<FlowWordingContext.Provider value={MIGRATE_WORDING}>{node}</FlowWordingContext.Provider>)
}

function categoryLoadFailure() {
  return (
    <ImportCategoryMatchingLayout
      index="03"
      description="Match each category."
      sourceLabel="Category"
      rows={[]}
      empty={{ title: 'None', description: 'None' }}
      options={[]}
      categoriesLoading={false}
      categoriesFailed
      refetchCategories={() => {}}
    />
  )
}

describe('the category matching step when the categories could not be loaded', () => {
  it('says every category in this import would be new outside the migrate page', () => {
    expect(renderToStaticMarkup(categoryLoadFailure())).toContain('every category in this import would')
  })

  it('says every category in this migration would be new on the migrate page', () => {
    const markup = renderOnMigratePage(categoryLoadFailure())

    expect(markup).toContain('every category in this migration would')
    expect(markup).not.toContain('this import')
  })
})

describe('the commit footer', () => {
  it('says Commit import outside the migrate page', () => {
    expect(renderToStaticMarkup(footer())).toContain('Commit import')
    expect(renderToStaticMarkup(footer())).not.toContain('migration')
  })

  it('says Commit migration on the migrate page', () => {
    const markup = renderOnMigratePage(footer())

    expect(markup).toContain('Commit migration')
    expect(markup).not.toContain('Commit import')
  })
})

describe('the overlay of a failed run', () => {
  it('says the import failed outside the migrate page', () => {
    const markup = renderToStaticMarkup(overlay())

    expect(markup).toContain('Import failed')
    expect(markup).not.toContain('igration')
  })

  it('says the migration failed, and offers to go back to it, on the migrate page', () => {
    const markup = renderOnMigratePage(overlay())

    expect(markup).toContain('Migration failed')
    expect(markup).toContain('Back to migration')
    expect(markup).not.toMatch(/\bimport/i)
  })
})
