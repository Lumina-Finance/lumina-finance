import { useId } from 'react'
import { useDisabledReason } from '@/hooks/useDisabledReason'
import { deprecatedReason } from '@/pages/settings/components/security-section/providerStatus'

const BADGE_CLASS = 'rounded-full px-2 py-0.5 text-xs font-medium'

const LINKED_STYLE = {
  backgroundColor: 'var(--app-positive-soft)',
  color: 'var(--app-positive)',
}

// A provider the server dropped can't be used to sign in, so its badge takes the colour that marks what needs attention
const DEPRECATED_STYLE = {
  backgroundColor: 'var(--app-warning-soft)',
  color: 'var(--app-warning-text)',
}

interface ProviderStatusBadgeProps {
  displayName: string
  offered: boolean
  blinks: boolean
}

/**
 * The badge beside a linked provider's name: "Linked" while the server offers the provider, or "Deprecated"
 * once it no longer does
 *
 * "Deprecated" keeps the row as short as the others and shows the full reason in the app's tooltip that follows the pointer,
 * on keyboard focus or after a tap. The badge holds the reason after its label in screen-reader-only text, so
 * a screen reader reads both
 */
export function ProviderStatusBadge({ displayName, offered, blinks }: ProviderStatusBadgeProps) {
  const badgeId = useId()
  const reason = offered ? null : deprecatedReason(displayName)
  const { controlProps, handleBlockedClick, tooltip } = useDisabledReason(reason, badgeId)

  if (offered) {
    return (
      <span className={`${BADGE_CLASS} ${blinks ? 'app-blink-thrice' : ''}`} style={LINKED_STYLE}>
        Linked
      </span>
    )
  }

  return (
    <>
      <span
        id={badgeId}
        tabIndex={0}
        className={`${BADGE_CLASS} relative cursor-help focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--app-focus-ring)]`}
        style={DEPRECATED_STYLE}
        onMouseEnter={controlProps.onMouseEnter}
        onMouseMove={controlProps.onMouseMove}
        onMouseLeave={controlProps.onMouseLeave}
        onFocus={controlProps.onFocus}
        onBlur={controlProps.onBlur}
        onClick={handleBlockedClick}
      >
        Deprecated
        <span className="sr-only">. {reason}</span>
      </span>
      {tooltip}
    </>
  )
}
