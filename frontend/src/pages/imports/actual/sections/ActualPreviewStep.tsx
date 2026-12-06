import { ImportPreviewLayout } from '@/pages/imports/sections'
import { getSkippedRowsDisplay } from '@/pages/imports/utils'
import { MIGRATE_WORDING } from '@/pages/imports/utils/flowWording'
import { ActualSkippedRowsTable } from '@/pages/imports/actual/components'
import { ACTUAL_TRANSACTION_DECIMALS } from '@/pages/imports/actual/constants'
import type { ActualImportWorkflow } from '@/pages/imports/actual/hooks'

type ActualPreviewStepProps = Pick<
  ActualImportWorkflow,
  | 'budget'
  | 'importEstimate'
  | 'previewGroups'
  | 'predictedSkippedRows'
  | 'completedImport'
  | 'newAccountCount'
  | 'newCategoryCount'
  | 'importBuild'
  | 'importError'
  | 'importErrorLang'
  | 'importResult'
  | 'canCommitImport'
  | 'handleCommitImport'
>

/**
 * Preview and commit step of the Actual Budget import flow
 */
export function ActualPreviewStep({
  budget,
  importEstimate,
  previewGroups,
  predictedSkippedRows,
  completedImport,
  newAccountCount,
  newCategoryCount,
  importBuild,
  importError,
  importErrorLang,
  importResult,
  canCommitImport,
  handleCommitImport,
}: ActualPreviewStepProps) {
  const skipped = getSkippedRowsDisplay({
    liveForecastRows: predictedSkippedRows,
    completedImport,
    wording: MIGRATE_WORDING,
  })

  return (
    <ImportPreviewLayout
      // The budget step only exists once an export is staged
      index={budget ? '06' : '05'}
      stats={{ ...importEstimate, newAccountCount, newCategoryCount }}
      previewGroups={previewGroups}
      emptyDescription="Transactions compiled from the export will appear here."
      buildError={importBuild.errors[0] ?? null}
      importError={importError}
      importErrorLang={importErrorLang}
      imported={Boolean(importResult)}
      canCommit={canCommitImport}
      onCommit={handleCommitImport}
    >
      {skipped.totalCount > 0 && (
        <ActualSkippedRowsTable
          title={skipped.title}
          rows={skipped.rows}
          decimals={budget?.budgetDecimals ?? ACTUAL_TRANSACTION_DECIMALS}
        />
      )}
      {importBuild.cutNoteRows.length > 0 && (
        <div className="mb-4">
          <ActualSkippedRowsTable
            title={`${importBuild.cutNoteRows.length} row${importBuild.cutNoteRows.length === 1 ? '' : 's'} worth a look`}
            rows={importBuild.cutNoteRows}
            decimals={budget?.budgetDecimals ?? ACTUAL_TRANSACTION_DECIMALS}
            tone="warning"
            toggleLabel="rows worth a look"
            reasonHeader="Note"
          />
        </div>
      )}
    </ImportPreviewLayout>
  )
}
