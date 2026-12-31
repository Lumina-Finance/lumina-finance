import { useState, type FormEvent } from 'react'
import { PendingLabel } from '@/components/loading/PendingLabel'
import { HintButton } from '@/components/tooltips/HintButton'
import { Check, X } from 'lucide-react'
import InlineNameInput from '@/pages/settings/components/shared/InlineNameInput'
import { useUpdateTag, type Tag } from '@/api/tags'
import { scopeLabel } from '@/pages/settings/components/tag-settings-section/utils'

/**
 * Turns a tag row into a small form for renaming it, saving in place without leaving the list
 *
 * Submitting with nothing changed just cancels the edit rather than sending a pointless update,
 * and an empty name is rejected before the request goes out
 */
export default function InlineTagEdit({ isLast, tag, onCancel }: { isLast: boolean; tag: Tag; onCancel: () => void }) {
  const updateTag = useUpdateTag()
  const [name, setName] = useState(tag.name)
  const [formError, setFormError] = useState<string | null>(null)

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (updateTag.isPending) return

    const trimmed = name.trim()
    if (!trimmed) {
      setFormError('Name is required.')
      return
    }
    if (trimmed === tag.name) {
      onCancel()
      return
    }

    updateTag.mutate(
      {
        tagId: tag.id,
        payload: { name: trimmed },
      },
      {
        onSuccess: onCancel,
        onError: (error) => {
          setFormError(error instanceof Error ? error.message : 'Failed to update tag.')
        },
      },
    )
  }

  return (
    <tr style={{ borderBottom: isLast ? 'none' : '1px solid var(--app-border)' }}>
      <td colSpan={2} className="py-2 pl-4 pr-4 align-top">
        <form
          className="settings-row-editor grid min-h-10 grid-cols-[minmax(0,1fr)_7rem] items-start gap-3"
          onSubmit={handleSubmit}
          noValidate
        >
          <div className="min-w-0">
            <InlineNameInput
              value={name}
              onChange={(event) => {
                setName(event.target.value)
                setFormError(null)
              }}
              maxLength={64}
              aria-label={`${tag.name} name`}
              required
            />
            <p className="mt-1 truncate text-xs" style={{ color: 'var(--app-text-muted)' }}>
              {scopeLabel(tag)}
            </p>
            {formError && (
              <p className="mt-1 text-sm" style={{ color: 'var(--app-negative)' }}>
                {formError}
              </p>
            )}
          </div>
          <div className="flex justify-end gap-1.5">
            <HintButton
              type="submit"
              className="app-icon-button"
              disabled={updateTag.isPending}
              aria-label={`Save ${tag.name}`}
              hint="Save"
            >
              <PendingLabel pending={updateTag.isPending} name="Saving">
                <Check size={16} aria-hidden />
              </PendingLabel>
            </HintButton>
            <HintButton
              className="app-icon-button"
              onClick={onCancel}
              disabled={updateTag.isPending}
              aria-label={`Cancel editing ${tag.name}`}
              hint="Cancel"
            >
              <X size={16} aria-hidden />
            </HintButton>
          </div>
        </form>
      </td>
    </tr>
  )
}
