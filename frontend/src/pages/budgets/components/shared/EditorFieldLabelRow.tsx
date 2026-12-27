import { FieldErrorLayout } from '@/components/forms/FieldErrorLayout'
import type { BudgetEditorFieldLabelRowProps } from '@/pages/budgets/types'
import { budgetFieldErrorId } from '@/pages/budgets/utils/form'

/**
 * Renders a form label with animated inline validation text, above the field passed as its children. A
 * message too long for the label row goes under the field, so the label never breaks word by word
 */
export default function BudgetEditorFieldLabelRow({
  label,
  htmlFor,
  error,
  errorUnderField,
  children,
}: BudgetEditorFieldLabelRowProps) {
  return (
    <FieldErrorLayout
      label={
        <label htmlFor={htmlFor} className="app-label block min-w-0 text-[0.9375rem] leading-5">
          {label}
        </label>
      }
      error={error}
      errorId={htmlFor && budgetFieldErrorId(htmlFor)}
      errorUnderField={errorUnderField}
      rowClassName="mb-1.5 items-start"
    >
      {children}
    </FieldErrorLayout>
  )
}
