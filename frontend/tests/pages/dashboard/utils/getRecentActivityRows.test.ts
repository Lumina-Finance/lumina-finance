/**
 * Tests the recent activity rows, so each row's title falls back to the note when there is no merchant
 * and income is told apart from spending. They also catch a split transaction named by its first part's
 * category, as if all of it were spent there
 */
import { describe, expect, it } from 'vitest'
import { getRecentActivityRows } from '@/pages/dashboard/utils/getRecentActivityRows'
import { createCategory, createTransaction } from './fixtures'

describe('recent activity rows', () => {
  it('builds recent activity rows with category and title fallbacks', () => {
    const rows = getRecentActivityRows(
      [
        createTransaction({
          id: 'income',
          category_id: 'category-income',
          merchant_name: 'Payroll',
          amount: 250000,
        }),
        createTransaction({
          id: 'note-fallback',
          category_id: 'category-expense',
          merchant_name: null,
          notes: 'Coffee shop',
        }),
      ],
      [
        createCategory({ id: 'category-income', name: 'Salary', kind: 'income' }),
        createCategory({ id: 'category-expense', name: 'Dining', kind: 'expense' }),
      ],
    )

    expect(rows).toMatchObject([
      { title: 'Payroll', isIncome: true, category: { name: 'Salary' } },
      { title: 'Coffee shop', isIncome: false, category: { name: 'Dining' } },
    ])
  })

  it.each([
    [[createTransaction({ id: 'a' }), createTransaction({ id: 'b' })], 'Split into 2'],
    [undefined, 'Split'],
  ])('names a split transaction by its split rather than its first part (%#)', (parts, name) => {
    const [row] = getRecentActivityRows(
      [createTransaction({ category_id: 'category-expense', merchant_name: 'Costco', is_split: true, parts })],
      [createCategory({ id: 'category-expense', name: 'Groceries', kind: 'expense' })],
    )

    expect(row).toMatchObject({ title: 'Costco', isIncome: false, category: { name } })
  })
})
