import type { TaxAdvantagedCategory } from '@/api/tax-advantaged-categories'
import type { DropdownOption } from '@/components/dropdown/Dropdown'

/**
 * Shows only top-level tax-advantaged categories matching the selected account currency
 */
export function buildCreateAccountTaxPlanOptions(
  taxAdvantagedCategories: TaxAdvantagedCategory[],
  currency: string,
): DropdownOption[] {
  return [
    { value: '', label: 'None' },
    ...taxAdvantagedCategories
      .filter((category) => category.group_id === null && category.currency === currency)
      .map((category) => ({ value: category.id, label: category.name })),
  ]
}
