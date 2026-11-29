import { ImportRowProblemsTable, ImportRowWarningsTable } from '@/pages/imports/components'
import { ImportPreviewLayout } from '@/pages/imports/sections'
import { getSkippedRowsDisplay } from '@/pages/imports/utils'
import { MIGRATE_WORDING } from '@/pages/imports/utils/flowWording'
import type { FireflyImportWorkflow } from '@/pages/imports/firefly/hooks'

type FireflyPreviewStepProps = Pick<
  FireflyImportWorkflow,
  | 'importEstimate'
  | 'previewGroups'
  | 'predictedSkippedRows'
  | 'predictedRowWarnings'
  | 'completedImport'
  | 'fireflyHeaders'
  | 'newAccountCount'
  | 'newCategoryCount'
  | 'budgetsFile'
  | 'importBuild'
  | 'importError'
  | 'importErrorLang'
  | 'importResult'
  | 'canCommitImport'
  | 'handleCommitImport'
>

// The export's columns holding amounts, the transaction's own and the one in its foreign currency
const FIREFLY_AMOUNT_HEADERS = ['amount', 'foreign_amount']

/**
 * Preview and commit step of the Firefly III import flow, which also lists the rows that import but
 * are worth a look
 */
export function FireflyPreviewStep({
  importEstimate,
  previewGroups,
  predictedSkippedRows,
  predictedRowWarnings,
  completedImport,
  fireflyHeaders,
  newAccountCount,
  newCategoryCount,
  budgetsFile,
  importBuild,
  importError,
  importErrorLang,
  importResult,
  canCommitImport,
  handleCommitImport,
}: FireflyPreviewStepProps) {
  const skipped = getSkippedRowsDisplay({
    liveForecastRows: predictedSkippedRows,
    completedImport,
    wording: MIGRATE_WORDING,
  })

  return (
    <ImportPreviewLayout
      // The budget step only exists when a budgets export is staged
      index={budgetsFile ? '06' : '05'}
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
        <ImportRowProblemsTable
          title={skipped.title}
          rowProblems={skipped.rows}
          headers={fireflyHeaders}
          amountHeaders={FIREFLY_AMOUNT_HEADERS}
          toggleLabel="skipped rows"
          reasonLang="en"
          revealsOnReview
        />
      )}

      <ImportRowWarningsTable
        rowWarnings={predictedRowWarnings}
        headers={fireflyHeaders}
        amountHeaders={FIREFLY_AMOUNT_HEADERS}
      />
    </ImportPreviewLayout>
  )
}
