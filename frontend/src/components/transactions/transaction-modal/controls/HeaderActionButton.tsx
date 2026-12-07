import type { LucideIcon } from 'lucide-react'
import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'

interface HeaderActionButtonProps {
  Icon: LucideIcon

  /** The short word the button grows to show, such as Refund */
  label: string

  /** What a screen reader announces, when the label alone says too little */
  name?: string
  testId: string
  onClick: () => void

  /** Why the action can't be taken now, shown in the shared tooltip. Without one the button works */
  disabledReason?: string | null
}

/**
 * An action in the transaction window's header, such as Refund or Split. It rests with its icon and label and no
 * border, so one button never pushes its neighbour aside by growing, and its border and fill ease in under
 * the pointer and on keyboard focus. It stands 44px tall on a phone for a finger's tap. While the action can't
 * be taken it is held off, with the reason in the shared tooltip
 */
export default function HeaderActionButton({
  Icon,
  label,
  name = label,
  testId,
  onClick,
  disabledReason,
}: HeaderActionButtonProps) {
  return (
    <DisabledReasonButton
      data-testid={testId}
      aria-label={name}
      onClick={onClick}
      disabledReason={disabledReason}
      // The reason hangs from the button under the pointer too, as it does on keyboard focus, so it never covers the button
      hangReasonFromControl
      className="app-expanding-button app-expanding-button-open shrink-0 max-sm:h-11"
    >
      <Icon size={16} aria-hidden />
      <span className="app-expanding-button-label" aria-hidden>
        <span>{label}</span>
      </span>
    </DisabledReasonButton>
  )
}
