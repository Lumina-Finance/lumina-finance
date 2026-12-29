import { AnimatePresence, motion } from 'motion/react'
import { EyeOff } from 'lucide-react'
import { Switch } from '@/components/forms/Switch'
import { useDisabledReason } from '@/hooks/useDisabledReason'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import type { AccountFigure } from '@/utils/accountValue'
import { getDisabledReasonProps } from '@/utils/disabledReasonControl'
import { useRevealWhenGrown } from '@/pages/accounts/detail/hooks/useRevealWhenGrown'
import { EDIT_ACCOUNT_IDENTITY_FIELD_IDS, EASE } from '@/pages/accounts/detail/constants/accountDetail'
import { ArchiveBalanceWarning } from '@/pages/accounts/detail/components/edit-identity/controls/ArchiveBalanceWarning'
import { EditModalSection } from '@/pages/accounts/detail/components/edit-identity/layout/Section'

type AccountArchiveSectionProps = {
  sectionNumber: string
  isArchived: boolean
  isArchiving: boolean

  /** Locks the switch until the account's bank link has been read, since a link holds archiving back */
  isLinkLoading: boolean

  /** The one reason archiving is unavailable, the link's or the later transactions', or null when it is available. The switch shows it in a tooltip */
  archiveReason: string | null
  currentBalance: number
  currency: string

  /** What the account's figure is called, a balance or a value */
  figure: AccountFigure
  onToggle: (checked: boolean) => void
}

/**
 * Renders archive controls, warns when archiving will create a balance adjustment and explains
 * why archiving is unavailable while the account is linked or later-dated transactions remain
 */
export function AccountArchiveSection({
  sectionNumber,
  isArchived,
  isArchiving,
  isLinkLoading,
  archiveReason,
  currentBalance,
  currency,
  figure,
  onToggle,
}: AccountArchiveSectionProps) {
  const { ref: warningRef, reveal: revealWarning } = useRevealWhenGrown<HTMLDivElement>(isArchiving)

  // A user who may only read their data can't archive or restore, and the switch says why in its tooltip as
  // the other reasons do
  const readOnlyReason = useReadOnlyReason()
  const shownReason = readOnlyReason ?? archiveReason
  const reason = useDisabledReason(shownReason)
  const reasonProps = getDisabledReasonProps<HTMLElement>(reason, {})

  return (
    <EditModalSection number={sectionNumber} title="Archive">
      {/* The switch's input is visually hidden, so a press lands on the row, and the row refuses it as well,
          whether the switch is held for a reason or only until the link has been read. The row shows the reason
          under the pointer, and the switch shows it on keyboard focus. A switch held off for a reason stays
          focusable, so it keeps its ring whole and only the track, thumb and text fade */}
      <label
        htmlFor={EDIT_ACCOUNT_IDENTITY_FIELD_IDS.archive}
        className={`flex items-center justify-between gap-4 rounded-xl p-4 ${shownReason || isLinkLoading ? 'cursor-not-allowed' : 'cursor-pointer'}`}
        style={{
          background: 'var(--app-input-bg)',
          border: '1px solid var(--app-input-border)',
        }}
        onClick={reasonProps.onClick}
        onMouseEnter={reasonProps.onMouseEnter}
        onMouseMove={reasonProps.onMouseMove}
        onMouseLeave={reasonProps.onMouseLeave}
      >
        <span className={`min-w-0 transition-opacity motion-reduce:transition-none ${shownReason ? 'opacity-60' : ''}`}>
          <span className="flex items-center gap-2 font-medium">
            <EyeOff size={16} style={{ color: 'var(--app-text-muted)' }} aria-hidden />
            Archive account
          </span>
          <span className="mt-0.5 block text-sm" style={{ color: 'var(--app-text-muted)' }}>
            Move this account out of active lists while keeping its history.
          </span>
        </span>
        <Switch
          id={EDIT_ACCOUNT_IDENTITY_FIELD_IDS.archive}
          checked={isArchived}
          disabled={isLinkLoading}
          unavailable={shownReason !== null}
          describedBy={reasonProps['aria-describedby']}
          onChange={onToggle}
          onFocus={reasonProps.onFocus}
          onBlur={reasonProps.onBlur}
        />
      </label>
      {reason.tooltip}

      <AnimatePresence initial={false}>
        {isArchiving && (
          <motion.div
            ref={warningRef}
            // Announced as it appears, since what it says is the consequence of the switch just turned on
            role="alert"
            className="overflow-hidden"
            initial={{ height: 0, marginTop: 0, opacity: 0 }}
            animate={{ height: 'auto', marginTop: 12, opacity: 1 }}
            exit={{ height: 0, marginTop: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: EASE }}
            // It grows in at the foot of the dialog's scrolling body, so once it has, the body follows it as far
            // as it needs to for the whole warning to be read above the footer
            onAnimationComplete={revealWarning}
          >
            <ArchiveBalanceWarning balance={currentBalance} currency={currency} figure={figure} />
          </motion.div>
        )}
      </AnimatePresence>
    </EditModalSection>
  )
}
