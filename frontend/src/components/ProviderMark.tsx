import { Globe } from 'lucide-react'
import { API_BASE } from '@/api/config'
import { useUsableLogo } from '@/hooks/useUsableLogo'
import { getProviderLogoUrl } from '@/utils/providerLogo'

/**
 * Renders the mark for a sign-in provider: the logo the server holds for it, else the logo the app ships
 * for its display name, with a neutral globe fallback. Shared by the login buttons and the settings list
 *
 * A provider added by code may bring its own logo. The app's own server serves it at the address the
 * provider list gives. Only self-hosted identity providers have a shipped logo, matched by name, so a
 * person who names their provider after its app gets its logo. Any other name, or a logo that fails to
 * load, resolves to the globe, so the button is never broken. Every logo comes from the app's own
 * server, so showing one contacts no one else
 *
 * @param logoUrl - The logo's address relative to the API root, as the server gave it
 */
export function ProviderMark({ name, logoUrl, size = 16 }: { name?: string; logoUrl?: string | null; size?: number }) {
  const logo = useUsableLogo(logoUrl ? `${API_BASE}${logoUrl}` : getProviderLogoUrl(name))

  if (!logo.src) {
    return <Globe size={size} aria-hidden style={{ color: 'var(--app-text-muted)' }} />
  }

  return (
    <img
      src={logo.src}
      alt=""
      width={size}
      height={size}
      className="shrink-0 object-contain"
      {...logo.imageProps}
      aria-hidden
    />
  )
}
