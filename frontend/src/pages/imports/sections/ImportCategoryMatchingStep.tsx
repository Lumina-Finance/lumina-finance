import {
  CLEARED_CATEGORY_SOURCES_EXPLANATION,
  CLEARED_CATEGORY_SOURCES_TITLE,
  LEAVE_FOR_REVIEW_VALUE,
} from '@/pages/imports/constants'
import { ImportNotice } from '@/pages/imports/components'
import type { TransactionImportWorkflow } from '@/pages/imports/hooks'
import {
  getCategoryMatchKind,
  getCategorySourceLabel,
  getImportCategoryRenameField,
  getPreviewCategory,
  isExistingCategoryMatch,
} from '@/pages/imports/utils'
import { ImportCategoryMatchingLayout } from './ImportCategoryMatchingLayout'

type ImportCategoryMatchingStepProps = Pick<
  TransactionImportWorkflow,
  | 'importedCategories'
  | 'categoryMappings'
  | 'autoFilledCategories'
  | 'categoryCreateKinds'
  | 'categoryTypesBySource'
  | 'categoryRenames'
  | 'categoryById'
  | 'categoriesBeforeImport'
  | 'setCategoryCreateKinds'
  | 'setCategoryCreateNames'
  | 'setCategoryMappings'
  | 'categoryMatchOptions'
  | 'categoriesLoading'
  | 'categoriesFailed'
  | 'refetchCategories'
  | 'clearedCategorySourceLabels'
  | 'importResult'
>

/**
 * Category matching step of the generic CSV import flow, showing every category value found in the
 * mapped column, and (withdrawal, no category), (deposit, no category) and (transfer, no category) for
 * the rows with none
 */
export function ImportCategoryMatchingStep({
  importedCategories,
  categoryMappings,
  autoFilledCategories,
  categoryCreateKinds,
  categoryTypesBySource,
  categoryRenames,
  categoryById,
  categoriesBeforeImport,
  setCategoryCreateKinds,
  setCategoryCreateNames,
  setCategoryMappings,
  categoryMatchOptions,
  categoriesLoading,
  categoriesFailed,
  refetchCategories,
  clearedCategorySourceLabels,
  importResult,
}: ImportCategoryMatchingStepProps) {
  return (
    <ImportCategoryMatchingLayout
      index="04"
      description="Match each category in this import to one of yours, or queue a new one."
      sourceLabel="Category from file"
      empty={{
        title: 'No categories yet',
        description: 'Upload a file to list the categories its rows are filed under.',
      }}
      rows={importedCategories.map((category) => {
        const value = categoryMappings[category] ?? ''
        const detailKind = getCategoryMatchKind(
          value,
          categoryCreateKinds[category],
          categoryTypesBySource[category],
          categoryById,
        )
        const existingMatch = isExistingCategoryMatch(value)

        // A value answered "Create new" whose name and type the user already had lands on that
        // category, so it shows as that category, while its type stays open to change
        const landsOn = getPreviewCategory(
          category,
          categoryMappings,
          categoriesBeforeImport,
          categoryCreateKinds,
          categoryRenames,
          categoryTypesBySource,
        )

        // A category still to be created comes back as a placeholder the map does not hold, so only
        // a real category the user had counts as reused
        const reused = !existingMatch && landsOn && categoriesBeforeImport.has(landsOn.id) ? landsOn : undefined

        return {
          id: category,
          source: getCategorySourceLabel(category),
          autoFilled: autoFilledCategories.has(category),
          detailAutoFilled: !existingMatch && !categoryCreateKinds[category] && Boolean(detailKind),
          detailKind,
          detailDisabled: existingMatch || value === LEAVE_FOR_REVIEW_VALUE,
          onDetailKindChange: (kind) => setCategoryCreateKinds((current) => ({ ...current, [category]: kind })),
          value: reused?.id ?? value,
          onChange: (nextValue) => setCategoryMappings((current) => ({ ...current, [category]: nextValue })),
          rename: getImportCategoryRenameField(category, categoryRenames[category], (name) =>
            setCategoryCreateNames((current) => ({ ...current, [category]: name })),
          ),
        }
      })}
      options={categoryMatchOptions}
      categoriesLoading={categoriesLoading}
      categoriesFailed={categoriesFailed}
      refetchCategories={refetchCategories}
      isImportFinished={Boolean(importResult)}
    >
      {/* Shown only beside the categories it names, so neither a load failure nor an empty step
          carries it */}
      {!categoriesFailed && importedCategories.length > 0 && clearedCategorySourceLabels.length > 0 && (
        <ImportNotice title={CLEARED_CATEGORY_SOURCES_TITLE} items={clearedCategorySourceLabels}>
          {CLEARED_CATEGORY_SOURCES_EXPLANATION}
        </ImportNotice>
      )}
    </ImportCategoryMatchingLayout>
  )
}
