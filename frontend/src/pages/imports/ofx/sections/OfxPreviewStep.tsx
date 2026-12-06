import { ImportRulesCheck, ImportRulesNotice } from '@/pages/imports/components'
import { OfxReveal } from '@/pages/imports/ofx/components/OfxReveal'
import { OfxSkippedRowsTable } from '@/pages/imports/ofx/components/OfxSkippedRowsTable'
import { getOfxPreviewEmptyDescription } from '@/pages/imports/ofx/constants'
import type { OfxImportWorkflow } from '@/pages/imports/ofx/hooks'
import { ImportPreviewLayout } from '@/pages/imports/sections'
import { getSkippedRowsDisplay } from '@/pages/imports/utils'

type OfxPreviewStepProps = Pick<
  OfxImportWorkflow,
  | 'format'
  | 'importEstimate'
  | 'previewGroups'
  | 'predictedSkippedRows'
  | 'completedImport'
  | 'newAccountCount'
  | 'importBuild'
  | 'heldCheckNotice'
  | 'ruleCheckState'
  | 'ruleCheckNotice'
  | 'ruleCounts'
  | 'importError'
  | 'importErrorLang'
  | 'importResult'
  | 'canCommitImport'
  | 'handleCommitImport'
  | 'stagedFiles'
  | 'fixedAccount'
>

/**
 * Preview and commit step of the OFX import flow, numbered second where an account's page has no
 * account step before it
 */
export function OfxPreviewStep({
  format,
  importEstimate,
  previewGroups,
  predictedSkippedRows,
  completedImport,
  newAccountCount,
  importBuild,
  heldCheckNotice,
  ruleCheckState,
  ruleCheckNotice,
  ruleCounts,
  importError,
  importErrorLang,
  importResult,
  canCommitImport,
  handleCommitImport,
  stagedFiles,
  fixedAccount,
}: OfxPreviewStepProps) {
  const skipped = getSkippedRowsDisplay({ liveForecastRows: predictedSkippedRows, completedImport })

  return (
    <ImportPreviewLayout
      index={fixedAccount ? '02' : '03'}
      stats={{ ...importEstimate, newAccountCount, newCategoryCount: 0 }}
      previewGroups={previewGroups}
      emptyDescription={getOfxPreviewEmptyDescription(format.files.statementNoun)}
      buildError={importBuild.errors[0] ?? null}
      blocked={ruleCheckState ? <ImportRulesCheck check={ruleCheckState} /> : undefined}
      check={heldCheckNotice ?? ruleCheckNotice}
      importError={importError}
      importErrorLang={importErrorLang}
      imported={Boolean(importResult)}
      canCommit={canCommitImport}
      onCommit={handleCommitImport}
    >
      <OfxReveal show={skipped.totalCount > 0}>
        <OfxSkippedRowsTable title={skipped.title} rows={skipped.rows} areFilesNamed={stagedFiles.length > 1} />
      </OfxReveal>
      {importBuild.cutNoteRows.length > 0 && (
        <div className="mb-4">
          <OfxSkippedRowsTable
            title={`${importBuild.cutNoteRows.length} row${importBuild.cutNoteRows.length === 1 ? '' : 's'} worth a look`}
            rows={importBuild.cutNoteRows}
            areFilesNamed={stagedFiles.length > 1}
            tone="warning"
            toggleLabel="rows worth a look"
            reasonHeader="Note"
          />
        </div>
      )}
      {!ruleCheckState && ruleCounts.length > 0 && (
        <div className="mb-4">
          <ImportRulesNotice rules={ruleCounts} />
        </div>
      )}
    </ImportPreviewLayout>
  )
}
