import { useMemo } from 'react'
import { useAccounts, type AccountsOverview } from '@/api/accounts'
import { useCategories, type Category } from '@/api/categories'
import { useCurrencies, type Currency } from '@/api/currency'
import { useInstitutionsById, type Institution } from '@/api/institutions'
import type { DropdownOption } from '@/components/dropdown/Dropdown'
import {
  buildImportAccountOptions,
  buildImportCategoryMatchOptions,
  buildImportCurrencyOptions,
} from '@/pages/imports/utils'
import { IMPORT_WORDING, type FlowWording } from '@/pages/imports/utils/flowWording'
import { isImportableAccount } from '@/utils/importableAccount'

/**
 * Reference data shared by both import flows: the accounts, currencies, institutions and categories
 * the user already has, plus the dropdown options and by-id lookup maps built from them
 */
export interface ImportReferenceData {
  currencies: Currency[]
  categories: Category[] | undefined
  accountsLoading: boolean
  currenciesLoading: boolean
  categoriesLoading: boolean

  /**
   * Whether the currency list could not be fetched
   *
   * Reading a file needs the real list, since a code absent from it counts as no currency at all,
   * so both flows block their upload until the list arrives. This says which of the two things
   * happened, so the user is told to reload rather than to wait
   */
  currenciesError: boolean

  /**
   * Whether the accounts list has never arrived and the last attempt at it failed
   *
   * Both halves matter. A step with no list to map onto offers only "Create new account", so
   * everything gets mapped to new and the import duplicates accounts the user already has. A
   * refetch that fails over a list already in hand costs nothing, so it must not take the step
   * away, and neither must an empty list belonging to a user who has no accounts yet
   */
  accountsFailed: boolean

  /** Whether the categories list has never arrived and the last attempt at it failed */
  categoriesFailed: boolean

  /**
   * Whether each list has arrived at least once, which is what makes it safe to judge a stored
   * answer against
   *
   * A list that is still loading, whose first fetch failed, or whose query is switched off looks
   * exactly like a list with nothing in it, and clearing every answer against one of those would
   * throw away work the user has already done
   */
  accountsResolved: boolean
  categoriesResolved: boolean

  /**
   * Whether a list is in hand, no request for it is in flight, and the last one did not fail
   *
   * What makes the list current is the import page asking for a fresh one as it opens. This says
   * that ask has finished and worked, which is what a decision resting on an account being absent
   * has to wait for: the query cache is kept in local storage for six months and comes back
   * carrying its original timestamp, so a months-old list satisfies `accountsResolved` on its own,
   * and a source that matches nothing against it can match an account once the fresh list lands
   *
   * Judging a stored answer against a stale list is fine by comparison, since an account it no
   * longer lists has probably gone, which is why the two flags are separate
   */
  accountsCurrent: boolean

  refetchAccounts: () => void
  refetchCategories: () => void
  selectableAccounts: AccountsOverview[]
  allAccounts: AccountsOverview[]
  accountOptions: DropdownOption[]
  currencyOptions: DropdownOption[]
  categoryMatchOptions: DropdownOption[]
  accountById: Map<string, AccountsOverview>
  categoryById: Map<string, Category>

  /** The institutions the answers chose. The preview names only those, so the table is never read whole */
  institutionById: Map<string, Institution>
}

/**
 * Loads the accounts, currencies, institutions and categories both import flows resolve their
 * mappings against, and derives the dropdown options and by-id lookup maps every mapping step needs
 *
 * @param isImportFinished - Whether the import has run, and if so the account list counts as in hand
 *   whatever it is doing. A finished import is a record of what it did, and the list it refetches
 *   because of its own commit would otherwise take back the create-new answers it was run with
 *   until the request lands, leaving the preview asking for accounts again
 * @param institutionIds - The institutions the create-new answers chose, each read by its ID. The
 *   institutions table is shared and holds thousands of rows, so none of the flows reads it whole
 * @param wording - The words of the page the flow runs on, used for the dropdowns' action group.
 *   Defaults to the import page's
 */
export function useImportReferenceData({
  isImportFinished = false,
  institutionIds = [],
  wording = IMPORT_WORDING,
}: { isImportFinished?: boolean; institutionIds?: string[]; wording?: FlowWording } = {}): ImportReferenceData {
  const {
    data: accounts = [],
    isLoading: accountsLoading,
    isError: accountsError,
    isFetching: accountsFetching,
    dataUpdatedAt: accountsUpdatedAt,
    refetch: refetchAccountsQuery,
  } = useAccounts()
  const { data: currencies = [], isLoading: currenciesLoading, isError: currenciesError } = useCurrencies()

  // Reading the institutions gates nothing: the commit writes a null institution for a new account
  // that has none, so a step answered before they arrive still imports
  const institutionById = useInstitutionsById(institutionIds)
  const {
    data: categories,
    isLoading: categoriesLoading,
    isError: categoriesError,
    dataUpdatedAt: categoriesUpdatedAt,
    refetch: refetchCategoriesQuery,
  } = useCategories()

  // Neither an archived account nor one shared with the user at read level takes rows from an
  // import, so both are left out of every source rows are written to. A transfer's counterparty is
  // the one place they stay offerable, since recording it writes nothing to the account and the
  // transfer usually predates the archiving
  const selectableAccounts = useMemo(() => accounts.filter((account) => isImportableAccount(account)), [accounts])

  const accountOptions = useMemo(
    () => buildImportAccountOptions(selectableAccounts, wording),
    [selectableAccounts, wording],
  )

  const currencyOptions = useMemo(() => buildImportCurrencyOptions(currencies), [currencies])

  const categoryMatchOptions = useMemo(
    () => buildImportCategoryMatchOptions(categories, wording),
    [categories, wording],
  )

  // Every account, not only the selectable ones, or a transfer recording an archived or read-only
  // counterparty would preview with no name against it
  const accountById = useMemo(() => new Map(accounts.map((account) => [account.id, account])), [accounts])

  const categoryById = useMemo(
    () => new Map((categories ?? []).map((category) => [category.id, category])),
    [categories],
  )

  return {
    currencies,
    categories,
    accountsLoading,
    currenciesLoading,
    currenciesError,
    // Keyed on the list never having arrived rather than on it being empty, or a user who genuinely
    // has no accounts would lose the step to a failure message the moment a refetch failed, on the
    // one path where mapping everything to a new account is exactly right
    accountsFailed: accountsError && accountsUpdatedAt === 0,
    categoriesFailed: categoriesError && categoriesUpdatedAt === 0,

    // Set only when data is written, so it stays at zero through a first load, a first fetch that
    // failed, and a query switched off, and holds its earlier value when a later refetch fails
    accountsResolved: accountsUpdatedAt > 0,
    categoriesResolved: categoriesUpdatedAt > 0,
    accountsCurrent: isImportFinished || (accountsUpdatedAt > 0 && !accountsFetching && !accountsError),
    refetchAccounts: refetchAccountsQuery,
    refetchCategories: refetchCategoriesQuery,
    categoriesLoading,
    selectableAccounts,
    allAccounts: accounts,
    accountOptions,
    currencyOptions,
    categoryMatchOptions,
    accountById,
    categoryById,
    institutionById,
  }
}
