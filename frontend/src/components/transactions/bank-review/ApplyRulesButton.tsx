import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'

type ApplyRulesButtonProps = {
  /** Set while this press runs. The control is held off and dims, and a screen reader hears it is busy */
  isApplying: boolean

  /** Set while the other press of the block runs. The control is held off and dims */
  isHeldOff: boolean
  onApply: () => void

  /** What the control says. It is Reapply updated rules unless the person applies their rules themselves */
  label?: string
}

const LABEL = 'Reapply updated rules'

// The small breakpoint, where the sentence and the link share a line
const SHARES_LINE_QUERY = '(min-width: 640px)'

// The 4px margin adds to the notice's 8px gap, so the link sits 12px after the sentence
const LINK_CLASS =
  'app-inline-link ml-1 shrink-0 whitespace-nowrap font-medium underline underline-offset-2 transition-control aria-disabled:cursor-default aria-disabled:opacity-50'

// Drawn as Approve all is, the block's own button, across the tint under the sentence. Held off, the secondary
// button's own rule fades its text, border and fill, never the focus ring
const PHONE_BUTTON_CLASS =
  'app-secondary-button h-8 w-full justify-center whitespace-nowrap px-3.5 text-sm aria-disabled:cursor-default'

/**
 * Puts the waiting items through the import rules as they stand now and saves what the rules give.
 * Beside the sentence it is drawn as the retry of the block's failure notice is, as a link at the end of
 * the tinted line, so the line reads as one notice rather than holding a second button beside Approve all.
 * On a phone it takes the line under the sentence, where a link alone reads as stray text, so it is drawn
 * as the block's own button across the tint. It keeps its label while busy, so its width never changes
 */
export function ApplyRulesButton({ isApplying, isHeldOff, onApply, label = LABEL }: ApplyRulesButtonProps) {
  // The focus ring takes the selected navigation item's focus colour, since the usual one is under 3:1 on
  // the warning tint. Held off through aria-disabled rather than disabled, so a keyboard press keeps focus
  // on the control while it works, and the block can hand focus on once the offer goes
  const sharesLine = useMediaQuery(SHARES_LINE_QUERY)
  const heldOff = isApplying || isHeldOff
  const readOnlyReason = useReadOnlyReason()
  const className = `${sharesLine ? LINK_CLASS : PHONE_BUTTON_CLASS} focus-visible:outline-(--app-accent-nav-focus-border)`

  // The reason shows in the shared tooltip, so it takes the button that carries one. The busy hold below has no
  // reason to show, and the two never overlap, since nothing runs while the user may only read
  if (readOnlyReason !== null) {
    return (
      <DisabledReasonButton className={className} disabledReason={readOnlyReason}>
        {label}
      </DisabledReasonButton>
    )
  }

  return (
    <button
      type="button"
      className={className}
      aria-busy={isApplying}
      aria-disabled={heldOff}
      onClick={() => {
        if (!heldOff) onApply()
      }}
    >
      {label}
    </button>
  )
}
