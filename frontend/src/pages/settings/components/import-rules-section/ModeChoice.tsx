import { useId, useState } from 'react'
import type { ImportRulesMode, User } from '@/api/auth/types'
import { useUpdateProfile } from '@/api/user'
import { ChoiceCard } from '@/components/bank-link-flow/ChoiceCard'
import { Switch } from '@/components/forms/Switch'
import { useAuth } from '@/hooks/useAuth'
import { useDisabledReason } from '@/hooks/useDisabledReason'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import { useToast } from '@/hooks/useToast'
import { getDisabledReasonProps } from '@/utils/disabledReasonControl'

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

/** The two settings of the import rules, one of which a press changes */
type RulesSettings = Partial<Pick<User, 'import_rules_mode' | 'import_rules_either_direction'>>

/**
 * Chooses when the import rules apply, under a visible heading that also names the group of choices: on a
 * press of the person's own, as each transaction is imported, or as each is imported with the bank
 * transactions the rules or auto-match complete going straight to the ledger. A switch beneath the choices
 * says whether the rules set categories in either direction
 *
 * Each setting saves as it is changed and shows at once. With no save button to press, a message says when
 * it is saved, and a refused change goes back to the saved one with the reason. The controls stay enabled
 * while one saves, since disabling the focused one would drop keyboard focus, and a press made meanwhile
 * does nothing, so an earlier answer never overwrites a later one
 */
export function ImportRulesModeChoice() {
  const { user, setUser } = useAuth()
  const updateProfile = useUpdateProfile()
  const { showToast } = useToast()
  const readOnlyReason = useReadOnlyReason()
  const switchReason = useDisabledReason(readOnlyReason)
  const switchReasonProps = getDisabledReasonProps<HTMLElement>(switchReason, {})
  const [pending, setPending] = useState<RulesSettings>({})
  const [error, setError] = useState<string | null>(null)
  const headingId = useId()
  const switchId = useId()
  if (!user) return null
  const shown = { ...user, ...pending }

  const save = async (change: RulesSettings) => {
    if (updateProfile.isPending) return
    setError(null)
    setPending(change)
    try {
      setUser(await updateProfile.mutateAsync(change))
      showToast({ status: 'success', text: 'Import rules setting saved.' })
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Failed to save. Please try again.')
    } finally {
      setPending({})
    }
  }

  const choose = (mode: ImportRulesMode) => {
    if (mode !== user.import_rules_mode) void save({ import_rules_mode: mode })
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
            selected={shown.import_rules_mode === mode.value}
            onSurfaceSoft
            unavailableReason={readOnlyReason}
            onSelect={() => choose(mode.value)}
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
      <label
        htmlFor={switchId}
        className={`flex min-h-11 items-center justify-between gap-4 py-2 ${readOnlyReason ? 'cursor-not-allowed' : 'cursor-pointer'}`}
        onClick={switchReasonProps.onClick}
        onMouseEnter={switchReasonProps.onMouseEnter}
        onMouseMove={switchReasonProps.onMouseMove}
        onMouseLeave={switchReasonProps.onMouseLeave}
      >
        <span className={`min-w-0 ${readOnlyReason ? 'opacity-60' : ''}`}>
          <span className="block text-sm font-medium" style={{ color: 'var(--app-text)' }}>
            Set categories in either direction
          </span>
          <span className="block text-xs" style={{ color: 'var(--app-text-muted)' }}>
            Rules set their category whether money comes in or goes out
          </span>
        </span>
        <Switch
          id={switchId}
          checked={shown.import_rules_either_direction}
          busy={pending.import_rules_either_direction !== undefined}
          unavailable={readOnlyReason !== null}
          describedBy={switchReasonProps['aria-describedby']}
          onChange={(checked) => void save({ import_rules_either_direction: checked })}
          onFocus={switchReasonProps.onFocus}
          onBlur={switchReasonProps.onBlur}
        />
      </label>
      {switchReason.tooltip}
      {error && (
        <p role="alert" className="text-sm" style={{ color: 'var(--app-negative)' }}>
          {error}
        </p>
      )}
    </div>
  )
}
