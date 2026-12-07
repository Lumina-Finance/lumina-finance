import { Split } from 'lucide-react'
import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'

interface SplitButtonProps {
  onClick: () => void

  /** Why the transaction can't be split now, shown in the shared tooltip. Without one the button works */
  disabledReason?: string | null
}

/**
 * Splits the transaction on screen into parts. It wears the Refund button's look beside it in the window's
 * header: an icon at rest that grows its label under the pointer and on keyboard focus, and rests grown on a
 * touch screen. While a split can't start it is held off, with the reason in the shared tooltip
 */
export default function SplitButton({ onClick, disabledReason }: SplitButtonProps) {
  return (
    <DisabledReasonButton
      data-testid="split-transaction"
      aria-label="Split transaction"
      onClick={onClick}
      disabledReason={disabledReason}
      className="app-expanding-button shrink-0 max-sm:h-11"
    >
      <Split size={16} aria-hidden />
      <span className="app-expanding-button-label" aria-hidden>
        <span>Split</span>
      </span>
    </DisabledReasonButton>
  )
}
