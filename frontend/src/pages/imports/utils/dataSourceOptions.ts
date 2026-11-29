import type { DropdownOption } from '@/components/dropdown/Dropdown'
import type { ImportDataSource } from '@/pages/imports/types'

// The provider flows are newer and convert most of an export but not all of
// it, so their options are flagged as beta up front rather than letting that
// only surface once a file is staged
const DATA_SOURCE_OPTIONS: DropdownOption[] = [
  { value: 'generic', label: 'CSV' },
  { value: 'ofx', label: 'OFX/QFX' },
  { value: 'qif', label: 'Quicken 3.0 (QIF)', badge: 'Beta' },
  { value: 'firefly', label: 'Firefly III', badge: 'Beta' },
  { value: 'actual', label: 'Actual Budget', badge: 'Beta' },
]

/**
 * Picks the options a page offers from every source the app reads
 *
 * @param sources - The sources offered. They keep the order of the options above, whatever order this
 *   lists them in
 */
export function getDataSourceOptions(sources: readonly ImportDataSource[]): DropdownOption[] {
  return DATA_SOURCE_OPTIONS.filter((option) => sources.includes(option.value as ImportDataSource))
}
