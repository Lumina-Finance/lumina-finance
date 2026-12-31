import type { OidcLinkedIdentity } from '@/api/oidc'
import { useAuth } from '@/hooks/useAuth'
import { useRelativeTime } from '@/hooks/useRelativeTime'
import { DATE_FORMATS, formatDate } from '@/utils/date'

/**
 * When a linked provider was linked and when it was last used to sign in, as one muted line under its
 * email, so the row says whether the sign-in is still in use
 */
export function ProviderLinkDates({ identity }: { identity: OidcLinkedIdentity }) {
  const { user } = useAuth()
  const lastSignIn = useRelativeTime(identity.last_login_at)
  const linked = `Linked ${formatDate(new Date(identity.created_at), DATE_FORMATS.monthDayYear, user?.tz)}`

  return (
    <p className="text-sm" style={{ color: 'var(--app-text-subtle)' }}>
      {linked} · {lastSignIn ? `last signed in ${lastSignIn}` : 'not used to sign in yet'}
    </p>
  )
}
