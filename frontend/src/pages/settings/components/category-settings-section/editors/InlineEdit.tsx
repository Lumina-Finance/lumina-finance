import { useId, useRef, useState, type FormEvent } from 'react'
import { PendingLabel } from '@/components/loading/PendingLabel'
import { HintButton } from '@/components/tooltips/HintButton'
import { Check, X } from 'lucide-react'
import InlineNameInput from '@/pages/settings/components/shared/InlineNameInput'
import { useUpdateCategory, type Category } from '@/api/categories'
import CategoryIconSelector from '@/components/category-icon-selector/Selector'
import { getCategoryNameLengthProblem } from '@/components/reference-modals/categoryForm'
import { editableEmoji } from '@/pages/settings/components/category-settings-section/utils'

/**
 * Turns a category row into a small form for renaming it and choosing a new icon, saving in
 * place without leaving the list
 *
 * Submitting with nothing changed just closes the editor rather than sending a pointless
 * update, and a failed save keeps the row open with the reason beneath the name
 */
export default function InlineCategoryEdit({
  category,
  isLast,
  onCancel,
}: {
  category: Category
  isLast: boolean
  onCancel: () => void
}) {
  const updateCategory = useUpdateCategory()
  const formRef = useRef<HTMLFormElement | null>(null)
  const [form, setForm] = useState({
    name: category.name,
    icon: editableEmoji(category.icon),
  })
  const [formError, setFormError] = useState<string | null>(null)
  const errorId = useId()

  const setField = (field: 'name' | 'icon', value: string) => {
    setForm((current) => ({ ...current, [field]: value }))
    setFormError(null)
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (updateCategory.isPending) return

    const name = form.name.trim()
    if (!name) {
      setFormError('Name is required.')
      return
    }
    const lengthProblem = getCategoryNameLengthProblem(name)
    if (lengthProblem) {
      setFormError(`${lengthProblem}.`)
      return
    }
    if (name === category.name && form.icon === editableEmoji(category.icon)) {
      onCancel()
      return
    }

    updateCategory.mutate(
      {
        categoryId: category.id,
        payload: {
          name,
          icon: form.icon,
        },
      },
      {
        onSuccess: onCancel,
        onError: (error) => {
          setFormError(error instanceof Error ? error.message : 'Failed to update category.')
        },
      },
    )
  }

  return (
    <form
      ref={formRef}
      className="settings-row-editor grid min-h-14 grid-cols-[minmax(0,1fr)_auto] items-start gap-3 py-2"
      style={{ borderBottom: isLast ? 'none' : '1px solid var(--app-border)' }}
      onSubmit={handleSubmit}
      noValidate
    >
      <div className="flex min-w-0 items-start gap-3">
        <CategoryIconSelector
          value={form.icon}
          categoryName={category.name}
          onChange={(icon) => setField('icon', icon)}
          pickerAnchor="row"
          pickerAnchorRef={formRef}
        />
        <div className="min-w-0 flex-1">
          <InlineNameInput
            value={form.name}
            onChange={(event) => setField('name', event.target.value)}
            aria-label={`${category.name} name`}
            aria-invalid={formError ? true : undefined}
            aria-describedby={formError ? errorId : undefined}
            required
          />
          {formError && (
            <p id={errorId} role="alert" className="mt-1 text-sm" style={{ color: 'var(--app-negative)' }}>
              {formError}
            </p>
          )}
        </div>
      </div>
      <div className="flex min-h-9 items-center justify-end gap-1.5">
        <HintButton
          type="submit"
          className="app-icon-button h-9 w-9"
          disabled={updateCategory.isPending}
          aria-label={`Save ${category.name}`}
          hint="Save"
        >
          <PendingLabel pending={updateCategory.isPending} name="Saving">
            <Check size={16} aria-hidden />
          </PendingLabel>
        </HintButton>
        <HintButton
          className="app-icon-button h-9 w-9"
          onClick={onCancel}
          disabled={updateCategory.isPending}
          aria-label={`Cancel editing ${category.name}`}
          hint="Cancel"
        >
          <X size={16} aria-hidden />
        </HintButton>
      </div>
    </form>
  )
}
