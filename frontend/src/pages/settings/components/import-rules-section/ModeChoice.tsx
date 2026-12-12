import { useId, useState } from 'react'
import type { ImportRulesMode } from '@/api/auth/types'
import { useUpdateProfile } from '@/api/user'
import { ChoiceCard } from '@/components/bank-link-flow/ChoiceCard'
import { useAuth } from '@/hooks/useAuth'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import { useToast } from '@/hooks/useToast'

const MODES: { value: ImportRulesMode; label: string; hint: string }[] = [
  {
    value: 'manual',
    label: 'Apply rules myself',
    hint: 'Imported transactions wait for review with only what the file or bank provides',
  },
  {
    value: 'automatic',
    label: 'Apply rules automatically',
    hint: "Rules fill in each transaction as it's imported",
  },
  {
    value: 'skip_review',
    label: 'Apply rules and skip review',
    // A non-breaking hyphen keeps "auto-match" whole when the hint wraps on a phone
    hint: 'New bank transactions your rules or auto‑match fill in go straight to your ledger',
  },
]

/**
 * Chooses when the import rules apply, under a visible heading that also names the group of choices: on a
 * press of the person's own, as each transaction is imported, or as each is imported with the bank
 * transactions the rules or auto-match complete going straight to the ledger
 *
 * A choice saves as it is made, and the card shows the choice at once. With no save button to press, a
 * message says when the choice is saved, and a refused choice goes back to the saved one with the reason.
 * The cards stay enabled while a choice saves, since disabling the focused card would drop keyboard focus
 * out of the group, and a press made meanwhile does nothing
 */
export function ImportRulesModeChoice() {
  const { user, setUser } = useAuth()
  const updateProfile = useUpdateProfile()
  const { showToast } = useToast()
  const readOnlyReason = useReadOnlyReason()
  const [pending, setPending] = useState<ImportRulesMode | null>(null)
  const [error, setError] = useState<string | null>(null)
  const headingId = useId()
  if (!user) return null
  const shown = pending ?? user.import_rules_mode

  const choose = async (mode: ImportRulesMode) => {
    if (mode === user.import_rules_mode || updateProfile.isPending) return
    setError(null)
    setPending(mode)
    try {
      setUser(await updateProfile.mutateAsync({ import_rules_mode: mode }))
      showToast({ status: 'success', text: 'Import rules setting saved.' })
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Failed to save. Please try again.')
    } finally {
      setPending(null)
    }
  }

  return (
    <div className="space-y-2">
      <h3 id={headingId} className="text-base font-semibold">
        When rules apply
      </h3>
      <div className="space-y-2" role="radiogroup" aria-labelledby={headingId}>
        {MODES.map((mode) => (
          <ChoiceCard
            key={mode.value}
            selected={shown === mode.value}
            onSurfaceSoft
            unavailableReason={readOnlyReason}
            onSelect={() => void choose(mode.value)}
          >
            <span className="block text-sm font-medium" style={{ color: 'var(--app-text)' }}>
              {mode.label}
            </span>
            <span className="block text-xs" style={{ color: 'var(--app-text-muted)' }}>
              {mode.hint}
            </span>
          </ChoiceCard>
        ))}
      </div>
      {error && (
        <p role="alert" className="text-sm" style={{ color: 'var(--app-negative)' }}>
          {error}
        </p>
      )}
    </div>
  )
}
