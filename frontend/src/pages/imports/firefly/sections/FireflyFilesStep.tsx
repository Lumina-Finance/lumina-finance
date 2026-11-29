import { ImportFileSlot, ImportFilesStepLayout, ImportStagedFileList } from '@/pages/imports/components'
import type { ImportFileDraft } from '@/pages/imports/types'
import type { FireflyImportWorkflow } from '@/pages/imports/firefly/hooks'
import type { FireflyFileKind } from '@/pages/imports/firefly/types'

type FireflyFilesStepProps = Pick<
  FireflyImportWorkflow,
  | 'transactionsFile'
  | 'budgetsFile'
  | 'accountsFile'
  | 'processingFileKind'
  | 'fileIntakeErrors'
  | 'fireflyRows'
  | 'trackedAccounts'
  | 'importedCategories'
  | 'handleFireflyFileChange'
  | 'removeFireflyFile'
  | 'uploadBlockReason'
  | 'importResult'
>

// Firefly III's own guide, linked rather than repeated so the steps stay current as its screens change
const FIREFLY_EXPORT_DOCS_URL = 'https://docs.firefly-iii.org/tutorials/firefly-iii/exporting-data/'

// Each optional slot's hint says what skipping it costs
const FILE_SLOTS: Array<{ kind: FireflyFileKind; label: string; hint: string; required: boolean }> = [
  { kind: 'transactions', label: 'Transactions CSV', hint: 'The journal rows to migrate.', required: true },
  {
    kind: 'budgets',
    label: 'Budgets CSV',
    hint: 'Without it, create budgets by hand after the migration.',
    required: false,
  },
  {
    kind: 'accounts',
    label: 'Accounts CSV',
    hint: 'Without it, each new asset account is created as an active checking account unless you choose another type.',
    required: false,
  },
]

/**
 * Files step of the Firefly III import flow, with a required slot for the transactions export and
 * optional ones for the budgets and accounts exports, plus row, account, and category counts once
 * files are staged
 */
export function FireflyFilesStep({
  transactionsFile,
  budgetsFile,
  accountsFile,
  processingFileKind,
  fileIntakeErrors,
  fireflyRows,
  trackedAccounts,
  importedCategories,
  handleFireflyFileChange,
  removeFireflyFile,
  uploadBlockReason,
  importResult,
}: FireflyFilesStepProps) {
  const isImportFinished = Boolean(importResult)
  const filesByKind: Record<FireflyFileKind, ImportFileDraft | null> = {
    transactions: transactionsFile,
    budgets: budgetsFile,
    accounts: accountsFile,
  }

  return (
    <ImportFilesStepLayout
      title="Files"
      description={
        <>
          Upload the CSV files exported from Firefly III, following its{' '}
          <a
            href={FIREFLY_EXPORT_DOCS_URL}
            target="_blank"
            rel="noreferrer"
            className="app-inline-link font-medium underline underline-offset-2"
            style={{ color: 'var(--app-accent)' }}
          >
            guide to exporting data
          </a>
          .
        </>
      }
      stats={[
        { label: 'Rows', value: fireflyRows.length },
        { label: 'Accounts', value: trackedAccounts.length },
        { label: 'Categories', value: importedCategories.length },
      ]}
    >
      {FILE_SLOTS.map((slot, slotIndex) => {
        const file = filesByKind[slot.kind]

        // A rejected file never becomes a staged file, so the slot keeps its upload card and
        // reports the refusal in place
        const stagedFile = file && !file.error ? file : null

        return (
          <ImportFileSlot
            key={slot.kind}
            label={slot.label}
            required={slot.required}
            accept=".csv,text/csv"
            uploadTitle={`Upload ${slot.label.charAt(0).toLowerCase()}${slot.label.slice(1)}`}
            hint={slot.hint}
            // A finished import keeps its files as a record, so they can't be removed
            staged={
              stagedFile && (
                <ImportStagedFileList
                  files={[stagedFile]}
                  onRemove={isImportFinished ? undefined : () => removeFireflyFile(slot.kind)}
                />
              )
            }
            isStagedFileRecord={isImportFinished}
            processing={processingFileKind === slot.kind}
            // Every slot answers to a block, even where only one states why
            disabled={processingFileKind !== null || uploadBlockReason !== null}
            rejection={fileIntakeErrors[slot.kind] ?? file?.error ?? null}
            // A block is about the step rather than any one slot, so it is stated on the slot the
            // user reaches first and the others are only disabled. Repeating it would read as
            // separate problems, and each slot's message is a live region a screen reader announces
            blockReason={slotIndex === 0 ? uploadBlockReason : null}
            onFileChange={(selection) => handleFireflyFileChange(slot.kind, selection)}
          />
        )
      })}
    </ImportFilesStepLayout>
  )
}
