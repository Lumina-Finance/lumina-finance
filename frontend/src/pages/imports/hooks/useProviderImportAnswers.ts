import { useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import type { AccountsOverview } from '@/api/accounts'
import type { Category } from '@/api/categories'
import type { JournalImportRunResponse } from '@/api/provider-imports'
import { BALANCE_ADJUSTMENT_CATEGORY_NAME } from '@/utils/transfers'
import { CREATE_CATEGORY_VALUE } from '@/pages/imports/constants'
import type { ImportAccountSource, ImportCategoryKind } from '@/pages/imports/types'
import {
  alignNameAnswersWithValues,
  buildImportAccountOptions,
  dropVanishedAccountMappings,
  dropVanishedCategoryMappings,
  getImportCategoryRenames,
  isAutoFilledAccountSource,
  type ImportTagAnswers,
  type PreviewTagAnswers,
} from '@/pages/imports/utils'
import {
  getPersonalAccounts,
  getPersonalCategoryOptions,
  resolveProviderAccountMappings,
} from '@/pages/imports/utils/resourceScope'
import { MIGRATE_WORDING } from '@/pages/imports/utils/flowWording'
import { useImportReferenceData } from './useImportReferenceData'
import { useImportTagMatches } from './useImportTagMatches'

/**
 * The user's accounts, categories and currencies as a provider import reads them
 *
 * A provider import writes the user's own records, so its account and category choices leave out
 * every group one. The seeded categories the commit files transfer legs and balance rows under are
 * read here too, so the preview can show them
 */
export function useProviderImportReferenceData({
  transferCategoryName,
  isImportFinished,
  institutionIds,
}: {
  transferCategoryName: string
  isImportFinished: boolean

  /** The institutions the create-new answers chose, each read by its ID rather than from the whole table */
  institutionIds: string[]
}) {
  const reference = useImportReferenceData({ isImportFinished, institutionIds, wording: MIGRATE_WORDING })
  const { categories, selectableAccounts, categoryMatchOptions: allCategoryMatchOptions, categoryById } = reference

  const accountOptions = useMemo(
    () => buildImportAccountOptions(getPersonalAccounts(selectableAccounts), MIGRATE_WORDING),
    [selectableAccounts],
  )
  const categoryMatchOptions = useMemo(
    () => getPersonalCategoryOptions(allCategoryMatchOptions, categoryById),
    [allCategoryMatchOptions, categoryById],
  )

  const transferCategory = useMemo(
    () => (categories ?? []).find((category) => category.is_system && category.name === transferCategoryName),
    [categories, transferCategoryName],
  )
  const balanceAdjustmentCategory = useMemo(
    () =>
      (categories ?? []).find((category) => category.is_system && category.name === BALANCE_ADJUSTMENT_CATEGORY_NAME),
    [categories],
  )

  return { ...reference, accountOptions, categoryMatchOptions, transferCategory, balanceAdjustmentCategory }
}

/**
 * The accounts and categories a provider import's answers are guessed against. Once the import has
 * run it leaves out the ones the import created, so its locked answers keep showing what it did,
 * and a source that created an account or category is not matched to the one it made
 *
 * @param importResult - The finished import, or null while none has run
 */
export function useReferenceBeforeImport(
  {
    selectableAccounts,
    categories,
    categoryById,
  }: {
    selectableAccounts: AccountsOverview[]
    categories: Category[] | undefined
    categoryById: Map<string, Category>
  },
  importResult: JournalImportRunResponse | null,
) {
  return useMemo(() => {
    if (!importResult) return { selectableAccounts, categories, categoryById }

    const createdAccounts = new Set(importResult.created_account_ids)
    const createdCategories = new Set(importResult.created_category_ids)
    return {
      selectableAccounts: selectableAccounts.filter((account) => !createdAccounts.has(account.id)),
      categories: categories?.filter((category) => !createdCategories.has(category.id)),
      categoryById: new Map([...categoryById].filter(([id]) => !createdCategories.has(id))),
    }
  }, [categories, categoryById, importResult, selectableAccounts])
}

/**
 * Settles the account each source of a provider import is written to, from the answers the user
 * gave, a name match and the create-new default
 *
 * Every source takes rows or is created, so none can be answered as money outside the import
 */
export function useProviderAccountAnswers({
  sources,
  accountMappings,
  reference: { accountsResolved, accountsCurrent, accountById, selectableAccounts },
}: {
  sources: ImportAccountSource[]
  accountMappings: Record<string, string>
  reference: Pick<
    ReturnType<typeof useImportReferenceData>,
    'accountsResolved' | 'accountsCurrent' | 'accountById' | 'selectableAccounts'
  >
}) {
  // An answer pointing at a deleted account is dropped before anything is derived from it, or the
  // commit sends an id the server will refuse
  const liveAccountMappings = useMemo(
    () => (accountsResolved ? dropVanishedAccountMappings(accountMappings, accountById).mappings : accountMappings),
    [accountById, accountMappings, accountsResolved],
  )

  const resolvedAccountMappings = useMemo(
    () =>
      resolveProviderAccountMappings({
        sources,
        liveMappings: liveAccountMappings,
        selectableAccounts,
        accountsCurrent,
      }),
    [accountsCurrent, liveAccountMappings, selectableAccounts, sources],
  )

  const autoFilledAccountSources = useMemo(
    () =>
      new Set(
        sources
          .map((source) => source.id)
          .filter((source) =>
            isAutoFilledAccountSource(liveAccountMappings[source] ?? '', resolvedAccountMappings[source] ?? '', false),
          ),
      ),
    [liveAccountMappings, resolvedAccountMappings, sources],
  )

  // Read before the name match and the create-new default are layered on, so the batch bar can tell
  // an answer the user gave from one the step filled in for them
  const handAnsweredAccountSources = useMemo(
    () =>
      new Set(
        Object.entries(liveAccountMappings)
          .filter(([, choice]) => choice)
          .map(([source]) => source),
      ),
    [liveAccountMappings],
  )

  return { resolvedAccountMappings, autoFilledAccountSources, handAnsweredAccountSources }
}

/**
 * The user's category answers in a provider import: the category each source is matched to, and
 * the type and name of one created for it
 */
export function useProviderCategoryAnswerState() {
  const [categoryMappings, setCategoryMappings] = useState<Record<string, string>>({})
  const [categoryCreateKinds, setCategoryCreateKinds] = useState<Record<string, ImportCategoryKind>>({})
  const [categoryCreateNames, setCategoryCreateNames] = useState<Record<string, string>>({})

  const resetCategoryAnswers = () => {
    setCategoryMappings({})
    setCategoryCreateKinds({})
    setCategoryCreateNames({})
  }

  return {
    categoryMappings,
    categoryCreateKinds,
    categoryCreateNames,
    setCategoryMappings,
    setCategoryCreateKinds,
    setCategoryCreateNames,
    resetCategoryAnswers,
  }
}

/**
 * Settles the category each source of a provider import is written to, from the answers the user
 * gave and the import's own match, with the type and name each new category is created under
 *
 * @param sources - Each category source with the name a new category takes from it
 * @param inferMappings - The import's own match, filling in the sources the user left unanswered
 * @param proposedKinds - The type each new category is proposed with until the user picks one
 * @param fixedKindSources - Sources whose new category can only take its proposed type
 * @param appName - The app the import comes from, which a proposed new name carries
 */
export function useProviderCategoryAnswers({
  sources,
  answers: { categoryMappings, categoryCreateKinds, categoryCreateNames },
  inferMappings,
  proposedKinds,
  fixedKindSources,
  appName,
  reference: { categoriesResolved, categoryById },
}: {
  sources: Array<{ id: string; name: string }>
  answers: Pick<
    ReturnType<typeof useProviderCategoryAnswerState>,
    'categoryMappings' | 'categoryCreateKinds' | 'categoryCreateNames'
  >
  inferMappings: (liveMappings: Record<string, string>) => Record<string, string>
  proposedKinds: Record<string, ImportCategoryKind>
  fixedKindSources?: ReadonlySet<string>
  appName: string
  reference: Pick<ReturnType<typeof useImportReferenceData>, 'categoriesResolved' | 'categoryById'>
}) {
  // Same reason as the accounts: a match pointing at a deleted category would reach the commit
  const liveCategoryMappings = useMemo(
    () =>
      categoriesResolved ? dropVanishedCategoryMappings(categoryMappings, categoryById).mappings : categoryMappings,
    [categoriesResolved, categoryById, categoryMappings],
  )

  const resolvedCategoryMappings = useMemo(
    () => inferMappings(liveCategoryMappings),
    [inferMappings, liveCategoryMappings],
  )

  const autoFilledCategories = useMemo(
    () =>
      new Set(
        sources
          .map((source) => source.id)
          .filter(
            (source) => !liveCategoryMappings[source] && resolvedCategoryMappings[source] !== CREATE_CATEGORY_VALUE,
          ),
      ),
    [liveCategoryMappings, resolvedCategoryMappings, sources],
  )

  const resolvedCategoryKinds = useMemo(() => {
    const kinds: Record<string, ImportCategoryKind> = {}
    for (const { id } of sources) {
      kinds[id] = fixedKindSources?.has(id) ? proposedKinds[id] : (categoryCreateKinds[id] ?? proposedKinds[id])
    }
    return kinds
  }, [categoryCreateKinds, fixedKindSources, proposedKinds, sources])

  const categoryRenames = useMemo(
    () =>
      getImportCategoryRenames({
        sources,
        mappings: resolvedCategoryMappings,
        kinds: resolvedCategoryKinds,
        typedNames: categoryCreateNames,
        categoryById,
        appName,
      }),
    [appName, categoryById, categoryCreateNames, resolvedCategoryKinds, resolvedCategoryMappings, sources],
  )

  return { resolvedCategoryMappings, autoFilledCategories, resolvedCategoryKinds, categoryRenames }
}

/**
 * What the user has chosen for each tag name of a provider import: the tag it is pointed at, and the
 * name of one created for it, each held under the spelling shown when it was given
 */
export function useProviderTagAnswerState() {
  const [heldTagMappings, setHeldTagMappings] = useState<Record<string, string>>({})
  const [heldTagCreateNames, setHeldTagCreateNames] = useState<Record<string, string>>({})

  const resetTagAnswers = () => {
    setHeldTagMappings({})
    setHeldTagCreateNames({})
  }

  return { heldTagMappings, heldTagCreateNames, setHeldTagMappings, setHeldTagCreateNames, resetTagAnswers }
}

/**
 * Settles the tag answers of a provider import against the tags the export carries, with the checks
 * of which names already have a tag
 *
 * Names differing only in capitals are one tag, so each answer is read and written under the
 * spelling the step asks about now
 *
 * @param importedTags - One tag name per tag the export's rows carry
 * @param answers - What the user has chosen so far
 */
export function useProviderTagAnswers(
  importedTags: string[],
  {
    heldTagMappings,
    heldTagCreateNames,
    setHeldTagMappings,
    setHeldTagCreateNames,
  }: ReturnType<typeof useProviderTagAnswerState>,
) {
  const matches = useImportTagMatches(importedTags, MIGRATE_WORDING)

  const tagMappings = useMemo(
    () => alignNameAnswersWithValues(heldTagMappings, importedTags),
    [heldTagMappings, importedTags],
  )
  const tagCreateNames = useMemo(
    () => alignNameAnswersWithValues(heldTagCreateNames, importedTags),
    [heldTagCreateNames, importedTags],
  )

  const setTagMappings: Dispatch<SetStateAction<Record<string, string>>> = (update) => {
    setHeldTagMappings((current) => {
      const answers = alignNameAnswersWithValues(current, importedTags)
      return typeof update === 'function' ? update(answers) : update
    })
  }

  const setTagCreateNames: Dispatch<SetStateAction<Record<string, string>>> = (update) => {
    setHeldTagCreateNames((current) => {
      const answers = alignNameAnswersWithValues(current, importedTags)
      return typeof update === 'function' ? update(answers) : update
    })
  }

  // What each tag a row can be pointed at is called, for the preview to show the tag it will carry
  const tagLabelById = useMemo(
    () => new Map(matches.tagOptions.map((option) => [option.value, option.label])),
    [matches.tagOptions],
  )

  const tagAnswers = useMemo<ImportTagAnswers>(
    () => ({ importedTags, matchedTagByKey: matches.matchedTagByKey, tagMappings, tagCreateNames }),
    [importedTags, matches.matchedTagByKey, tagCreateNames, tagMappings],
  )

  const previewTagAnswers = useMemo<PreviewTagAnswers>(
    () => ({ ...tagAnswers, tagLabelById }),
    [tagAnswers, tagLabelById],
  )

  return {
    ...matches,
    importedTags,
    tagMappings,
    tagCreateNames,
    setTagMappings,
    setTagCreateNames,
    tagAnswers,
    previewTagAnswers,
  }
}
