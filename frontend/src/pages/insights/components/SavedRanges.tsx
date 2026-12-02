import { useState, type FormEvent } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { BookmarkPlus, X } from 'lucide-react'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import type { SavedInsightsRange } from '@/api/insights'
import LoadFailure from '@/components/errors/LoadFailure'
import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'
import {
  getRelativeRangeLabel,
  getSavedRangeApplyReason,
  getSaveRangeBlockedReason,
} from '@/pages/insights/utils/range'

const SAVED_RANGE_NAME_MAX_LENGTH = 64

// Matches the range pill's settle so a saved row eases in and collapses out in the same feel
const savedRangeSpring = { type: 'spring', stiffness: 420, damping: 34, mass: 0.9 } as const

type SavedRangesProps = {
  savedRanges: SavedInsightsRange[]

  /** The rejection the saved-ranges request reported */
  savedRangesError: unknown

  savedRangesFailed: boolean

  /** Whether the server holds saved ranges beyond the ones listed */
  hasMore: boolean
  loadingMore: boolean
  onLoadMore: () => void

  /** True while the builder's draft covers more than 20 years. Such a draft cannot be saved */
  draftRangeTooLong: boolean

  onSaveCurrentRange: (name: string) => Promise<void>
  onApplySavedRange: (range: SavedInsightsRange) => void
  onDeleteSavedRange: (rangeId: string) => void
}

/**
 * Lets a user name and save the active relative window, then reapply or delete saved ranges
 */
export function SavedRanges({
  savedRanges,
  savedRangesError,
  savedRangesFailed,
  hasMore,
  loadingMore,
  onLoadMore,
  draftRangeTooLong,
  onSaveCurrentRange,
  onApplySavedRange,
  onDeleteSavedRange,
}: SavedRangesProps) {
  const [name, setName] = useState('')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const shouldReduceMotion = useReducedMotion()
  const readOnlyReason = useReadOnlyReason()

  const trimmedName = name.trim()
  const rowTransition = shouldReduceMotion ? { duration: 0 } : savedRangeSpring

  /**
   * Says why Save is unavailable, or returns undefined while it can run
   */
  function getSaveBlockedReason() {
    return readOnlyReason ?? getSaveRangeBlockedReason({ isSaving, draftRangeTooLong, name: trimmedName }) ?? undefined
  }

  /**
   * Saves the active relative window under the entered name, surfacing duplicate names
   */
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (trimmedName === '' || isSaving || draftRangeTooLong || readOnlyReason !== null) return

    setIsSaving(true)
    setSaveError(null)
    try {
      await onSaveCurrentRange(trimmedName)
      setName('')
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Could not save this range')
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <div className="mt-2 border-t pt-2" style={{ borderColor: 'var(--app-border)' }}>
      <form onSubmit={handleSubmit} className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <input
            type="text"
            className={`app-input w-full text-sm ${saveError ? 'app-input-error' : ''}`}
            placeholder="Name this range"
            aria-label="Saved range name"
            maxLength={SAVED_RANGE_NAME_MAX_LENGTH}
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              setSaveError(null)
            }}
          />
          {saveError && (
            <p className="mt-1 text-xs" style={{ color: 'var(--app-negative)' }}>
              {saveError}
            </p>
          )}
        </div>
        <DisabledReasonButton
          type="submit"
          className="app-secondary-button flex shrink-0 items-center gap-1.5 text-sm"
          disabled={isSaving}
          disabledReason={getSaveBlockedReason()}
        >
          <BookmarkPlus size={15} aria-hidden />
          Save
        </DisabledReasonButton>
      </form>

      {/* Ranges cached from an earlier session survive a failed request, since the query cache is
          persisted, so the message sits above them rather than throwing a readable list away. The
          name field stays usable either way, because saving a new range is a write the failed read
          says nothing about */}
      {savedRangesFailed && <LoadFailure className="pt-2" error={savedRangesError} subject="Saved ranges" />}

      {/* A page of fifty rows would run the sticky panel past the screen, with Show more out of reach, so
          the rows scroll in their own box and the button stays under it */}
      <ul className={`max-h-[12rem] overflow-y-auto ${savedRanges.length > 0 ? 'mt-2' : ''}`}>
        <AnimatePresence initial={false}>
          {savedRanges.map((range) => (
            <motion.li
              key={range.id}
              initial={shouldReduceMotion ? false : { opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
              transition={rowTransition}
              style={{ overflow: 'hidden' }}
            >
              <div className="flex items-center gap-1 pb-1">
                <DisabledReasonButton
                  // A range too long to apply fades its text and takes no hover fill, as a held button does
                  className="app-card app-fade-label-only flex min-w-0 flex-1 items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-left text-sm transition-colors not-aria-disabled:hover:bg-[var(--app-accent-soft)] aria-disabled:cursor-not-allowed"
                  onClick={() => onApplySavedRange(range)}
                  hint={`Apply ${range.name}`}
                  disabledReason={getSavedRangeApplyReason(range)}
                >
                  <span className="min-w-0 truncate font-medium">{range.name}</span>
                  <span className="shrink-0 text-xs" style={{ color: 'var(--app-text-muted)' }}>
                    {getRelativeRangeLabel(range.amount, range.unit, range.qualifier)}
                  </span>
                </DisabledReasonButton>
                <DisabledReasonButton
                  className="app-icon-button h-8 w-8 shrink-0"
                  onClick={() => onDeleteSavedRange(range.id)}
                  hint={`Delete ${range.name}`}
                  aria-label={`Delete ${range.name}`}
                  disabledReason={readOnlyReason}
                >
                  <X size={15} aria-hidden />
                </DisabledReasonButton>
              </div>
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>

      {hasMore && (
        <button
          type="button"
          className="app-secondary-button mt-1 w-full text-sm"
          disabled={loadingMore}
          onClick={onLoadMore}
        >
          {loadingMore ? 'Loading…' : 'Show more'}
        </button>
      )}
    </div>
  )
}
