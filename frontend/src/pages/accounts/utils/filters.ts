import type { AccountKind, AccountType, AccountsOverview } from '@/api/accounts'
import type { OptionItem } from '@/components/filters/OptionList'
import type { FilterValues } from '@/pages/accounts/types/accounts'
import type { ShownInstitution } from '@/pages/accounts/utils/shownInstitutions'
import { resolveInstitutionLogoUrl } from '@/utils/institutionLogo'

const KIND_OPTIONS: OptionItem[] = [
  { value: 'asset', label: 'Assets' },
  { value: 'revolving', label: 'Revolving credit' },
  { value: 'amortizing', label: 'Amortizing debt' },
]

// Group labels mirror the account sections so filter options follow the page structure
export const TYPE_OPTIONS: OptionItem[] = [
  { value: 'checking', label: 'Checking', group: 'Assets' },
  { value: 'savings', label: 'Savings', group: 'Assets' },
  { value: 'term_deposit', label: 'Term deposit', group: 'Assets' },
  { value: 'cash', label: 'Cash', group: 'Assets' },
  { value: 'investment', label: 'Investment', group: 'Assets' },
  { value: 'property', label: 'Property', group: 'Assets' },
  { value: 'vehicle', label: 'Vehicle', group: 'Assets' },
  { value: 'credit_card', label: 'Credit card', group: 'Revolving credit' },
  { value: 'line_of_credit', label: 'Line of credit', group: 'Revolving credit' },
  { value: 'heloc', label: 'HELOC', group: 'Revolving credit' },
  { value: 'loan', label: 'Loan', group: 'Amortizing debt' },
  { value: 'mortgage', label: 'Mortgage', group: 'Amortizing debt' },
]

/**
 * Drops empty facet selections so downstream comparisons and the active-filter count only handle
 * facets that actually narrow the list
 */
export function getActiveFilters(filters: FilterValues) {
  const activeFilters = { ...filters }
  for (const key of Object.keys(activeFilters) as (keyof FilterValues)[]) {
    if (!activeFilters[key]?.length) delete activeFilters[key]
  }
  return activeFilters
}

/**
 * Builds sorted institution filter options from the institutions the list names, chosen or linked,
 * one for each institution the grouping gives a group of its own
 */
export function getInstitutionOptions(
  rows: AccountsOverview[],
  shownInstitutions: ReadonlyMap<string, ShownInstitution>,
): OptionItem[] {
  const seen = new Map<string, ShownInstitution>()
  for (const account of rows) {
    const shown = shownInstitutions.get(account.id)
    if (shown && !seen.has(shown.key)) seen.set(shown.key, shown)
  }
  return Array.from(seen.values(), (shown) => ({
    value: shown.key,
    label: shown.name,
    imageUrl: resolveInstitutionLogoUrl(shown.institution),
  })).sort((a, b) => a.label.localeCompare(b.label))
}

/**
 * Keeps account kind filter options limited to kinds that exist in the current account list
 */
export function getKindOptions(rows: AccountsOverview[]): OptionItem[] {
  const present = new Set(rows.map((account) => account.account_kind))
  return KIND_OPTIONS.filter((option) => present.has(option.value as AccountKind))
}

/**
 * Keeps account type filter options limited to types that exist in the current account list
 */
export function getTypeOptions(rows: AccountsOverview[]): OptionItem[] {
  const present = new Set(rows.map((account) => account.account_type))
  return TYPE_OPTIONS.filter((option) => present.has(option.value as AccountType))
}

/**
 * Matches an account against the search text by its name and the institution the list names for it,
 * so a query narrows the list the same way whether the user types the account or its bank
 */
function isAccountMatchingSearch(
  account: AccountsOverview,
  shown: ShownInstitution | undefined,
  query: string,
): boolean {
  if (account.name.toLowerCase().includes(query)) return true
  return shown?.name.toLowerCase().includes(query) ?? false
}

/**
 * Applies the active facet selections and the search text, keeping an account only when it matches at
 * least one selected value in every active facet. Accounts the list names no institution for stay
 * hidden once an institution facet is active, since they cannot match any selected institution
 *
 * @param shownInstitutions - The institution the list names for each account, from `getShownInstitutions`
 */
export function getFilteredRows(
  rows: AccountsOverview[],
  filters: FilterValues,
  search: string,
  shownInstitutions: ReadonlyMap<string, ShownInstitution>,
) {
  const query = search.trim().toLowerCase()
  return rows.filter((account) => {
    const shown = shownInstitutions.get(account.id)
    if (filters.institution_id && !(shown && filters.institution_id.includes(shown.key))) return false
    if (filters.account_kind && !filters.account_kind.includes(account.account_kind)) return false
    if (filters.account_type && !filters.account_type.includes(account.account_type)) return false
    if (query && !isAccountMatchingSearch(account, shown, query)) return false
    return true
  })
}
