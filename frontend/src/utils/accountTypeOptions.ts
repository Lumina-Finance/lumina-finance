import type { DropdownOption } from '@/components/dropdown/Dropdown'

/** Every type an account can be created as, grouped by what it holds or owes */
export const CREATE_ACCOUNT_TYPE_OPTIONS: DropdownOption[] = [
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
