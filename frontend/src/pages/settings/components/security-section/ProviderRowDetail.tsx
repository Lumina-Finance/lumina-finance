import type { OidcLinkedIdentity } from '@/api/oidc'

const MUTED_STYLE = { color: 'var(--app-text-muted)' }
// The note says the sign-in can no longer be used, so it takes the colour that marks what needs attention
const WARNING_STYLE = { color: 'var(--app-warning-text)' }

interface ProviderRowDetailProps {
  identity: OidcLinkedIdentity | null
  offered: boolean
}

/**
 * The lines under a provider's name: the linked email, or "Not linked", and a note of its own when the
 * server no longer offers the provider
 *
 * The note has its own line so it wraps instead of ending in an ellipsis. On a phone even a short email
 * leaves little room, so a note after it would be cut off
 */
export function ProviderRowDetail({ identity, offered }: ProviderRowDetailProps) {
  return (
    <>
      <p className="truncate text-sm" style={MUTED_STYLE}>
        {identity ? identity.email : 'Not linked'}
      </p>
      {identity && !offered && (
        <p className="text-sm" style={WARNING_STYLE}>
          No longer offered by this server
        </p>
      )}
    </>
  )
}
