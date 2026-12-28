import { LogOut } from 'lucide-react'
import { ProfilePicture } from '@/components/display/ProfilePicture'
import { UserRowLine } from '@/slots/userRowLine'

interface NavigationUserProfileProps {
  displayName: string
  initials: string
  logout: () => Promise<void>
}

/**
 * Renders the authenticated user row and logout action in the navigation footer
 */
export function NavigationUserProfile({ displayName, initials, logout }: NavigationUserProfileProps) {
  return (
    <div className="app-nav-user">
      <ProfilePicture initials={initials} className="app-nav-user-avatar h-7 w-7 text-xs" />
      <div className="app-nav-user-meta min-w-0 overflow-hidden">
        <p className="truncate text-sm font-medium" style={{ color: 'var(--app-text)' }}>
          {displayName}
        </p>
        <p className="truncate text-[0.6875rem]" style={{ color: 'var(--app-text-subtle)' }}>
          <UserRowLine />
        </p>
      </div>
      <button
        type="button"
        onClick={() => {
          void logout()
        }}
        aria-label="Log out"
        className="app-nav-user-logout app-icon-button shrink-0"
      >
        <LogOut size={14} aria-hidden />
      </button>
    </div>
  )
}
