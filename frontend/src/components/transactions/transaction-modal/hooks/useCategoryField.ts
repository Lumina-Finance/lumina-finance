import { useMemo } from 'react'
import type { Category } from '@/api/categories'
import { buildCategoryOptions } from '@/components/transactions/transaction-modal/utils/categories'
import {
  getCategorySelectionTransition,
  isModalBalanceAdjustmentCategory,
} from '@/components/transactions/transaction-modal/utils/categoryTransitions'
import {
  getCreditRepaymentSteer,
  type CreditRepaymentSteer,
} from '@/components/transactions/transaction-modal/utils/creditRepayment'
import type { TransactionFormValues, TransactionModalKind } from '@/components/transactions/transaction-modal/types'

interface UseCategoryFieldOptions {
  categories: Category[]

  /** Whether the form's account is a property or vehicle */
  accountHoldsValue: boolean
  readOnly: boolean
  form: TransactionFormValues
  applyKindChange: (nextKind: TransactionModalKind, fields?: Partial<TransactionFormValues>) => void
  clearSubmitError: () => void
  closeModal: () => void
}

interface CategoryFieldState {
  categoryById: Map<string, Category>
  categoryOptions: ReturnType<typeof buildCategoryOptions>

  /** The categories the transaction itself can take, fewer than all of them in a property or vehicle account */
  offeredCategoryOptions: ReturnType<typeof buildCategoryOptions>
  selectedCategory: Category | undefined
  isBalanceAdjustmentCategory: boolean
  creditRepaymentSteer: CreditRepaymentSteer
  handleCategoryChange: (categoryId: string) => void
  handleCategoryCreated: (category: Category) => void
}

/**
 * Owns category selection, the category-driven kind switch, and inline category creation
 */
export function useCategoryField({
  categories,
  accountHoldsValue,
  readOnly,
  form,
  applyKindChange,
  clearSubmitError,
  closeModal,
}: UseCategoryFieldOptions): CategoryFieldState {
  const categoryById = useMemo(() => {
    const map = new Map<string, Category>()
    categories.forEach((c) => map.set(c.id, c))
    return map
  }, [categories])

  const categoryOptions = useMemo(() => buildCategoryOptions(categories, form.kind), [categories, form.kind])

  const selectedCategory = form.category_id ? categoryById.get(form.category_id) : undefined

  // A balance adjustment never counts toward cash flow, so warn when it is picked
  const isBalanceAdjustmentCategory = isModalBalanceAdjustmentCategory(selectedCategory)

  // A property or vehicle changes only by balance adjustments, so its transactions are offered no other
  // category than the one they already have
  const offeredCategoryOptions = useMemo(
    () =>
      accountHoldsValue
        ? categoryOptions.filter(
            ({ value }) => value === form.category_id || isModalBalanceAdjustmentCategory(categoryById.get(value)),
          )
        : categoryOptions,
    [accountHoldsValue, categoryById, categoryOptions, form.category_id],
  )

  const creditRepaymentSteer = getCreditRepaymentSteer(selectedCategory, categories, readOnly)

  const handleCategoryChange = (categoryId: string) => {
    const category = categoryById.get(categoryId)
    const transition = getCategorySelectionTransition(category, categoryId, form.kind)
    // Auto-switch the kind toggle to match the chosen category. Balance Adjustment has no
    // counterparty, so a pending counterparty-account answer or a symmetric pair set up under a
    // real transfer category no longer applies once the category switches to it
    applyKindChange(transition.nextKind, transition.fields)
    clearSubmitError()
  }

  const handleCategoryCreated = (category: Category) => {
    applyKindChange(category.kind as TransactionModalKind, { category_id: category.id })
    clearSubmitError()
    closeModal()
  }

  return {
    categoryById,
    categoryOptions,
    offeredCategoryOptions,
    selectedCategory,
    isBalanceAdjustmentCategory,
    creditRepaymentSteer,
    handleCategoryChange,
    handleCategoryCreated,
  }
}
