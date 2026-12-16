import { KeyRound } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import {
  beginOidcLink,
  removeOidcIdentity,
  useOidcIdentities,
  useOidcProviders,
  useRefreshOidcIdentities,
  type OidcLinkedIdentity,
  type OidcProvider,
} from '@/api/oidc'
import { ProviderMark } from '@/components/ProviderMark'
import { StepUpModal, type StepUpCredentials } from '@/components/two-factor/StepUpModal'
import { ProviderLinkDates } from '@/pages/settings/components/security-section/ProviderLinkDates'
import { ProviderReauthModal } from '@/pages/settings/components/security-section/ProviderReauthModal'
import { ProviderRowDetail } from '@/pages/settings/components/security-section/ProviderRowDetail'
import { SettingsSummaryRow } from '@/pages/settings/components/security-section/SummaryRow'
import { useProviderReauth } from '@/pages/settings/hooks/useProviderReauth'
import { markOidcIntent } from '@/utils/oidcIntent'
import { withMinDelay } from '@/utils/timing'

// Operator documentation for configuring providers, shown when none are available
const OIDC_SETUP_DOCS_URL = 'https://docs.luminafinance.co/self-hosting/single-sign-on'

const LINKED_BADGE_STYLE = {
  backgroundColor: 'var(--app-positive-soft)',
  color: 'var(--app-positive)',
}

// One row per provider the server offers or the account has linked, so a link that
// outlived its provider configuration still shows instead of silently disappearing
interface ProviderRow {
  slug: string
  displayName: string
  logoUrl: string | null
  identity: OidcLinkedIdentity | null
  offered: boolean
}

/**
 * Builds the unified row list from the offered providers and the account's linked identities
 */
function buildProviderRows(providers: OidcProvider[], identities: OidcLinkedIdentity[]): ProviderRow[] {
  const rows: ProviderRow[] = providers.map((provider) => ({
    slug: provider.slug,
    displayName: provider.display_name,
    logoUrl: provider.logo_url,
    identity: identities.find((identity) => identity.provider_slug === provider.slug) ?? null,
    offered: true,
  }))

  for (const identity of identities) {
    if (!rows.some((row) => row.slug === identity.provider_slug)) {
      rows.push({
        slug: identity.provider_slug,
        displayName: identity.provider_display_name,
        logoUrl: identity.provider_logo_url,
        identity,
        offered: false,
      })
    }
  }
  return rows
}

/**
 * The security-card entry for single sign-on: one row per provider showing its linked state, with
 * link and unlink actions
 *
 * An account with a password steps up with it. A passwordless account has none, so it re-confirms
 * with a linked provider instead, which returns here to resume the action it started
 */
export default function SignInProviderControls() {
  const refreshOidcIdentities = useRefreshOidcIdentities()
  const location = useLocation()
  const navigate = useNavigate()
  const providers = useOidcProviders()
  const identities = useOidcIdentities()
  const reauth = useProviderReauth()

  const [linkTarget, setLinkTarget] = useState<ProviderRow | null>(null)
  const [removeTarget, setRemoveTarget] = useState<OidcLinkedIdentity | null>(null)
  const [resumeError, setResumeError] = useState<string | null>(null)

  const sectionRef = useRef<HTMLDivElement>(null)

  // Captured once on mount so the arrival cues survive clearing the navigation state
  const [justLinkedSlug] = useState<string | null>(
    () => (location.state as { linkedProvider?: string } | null)?.linkedProvider ?? null,
  )

  const linkedIdentities = identities.data?.identities ?? []
  const hasPassword = identities.data?.has_password ?? true
  const rows = buildProviderRows(providers.data ?? [], linkedIdentities)

  const isLoading = providers.isLoading || identities.isLoading

  // A fresh link centres its section and consumes the state, so a reload or back navigation does not
  // replay the scroll and blink
  const identitiesReady = identities.data !== undefined
  useEffect(() => {
    if (!justLinkedSlug || !identitiesReady) return
    sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    navigate({ pathname: location.pathname, hash: location.hash }, { replace: true, state: null })
  }, [justLinkedSlug, identitiesReady, navigate, location.pathname, location.hash])

  // A passwordless reauth returns here to resume the action it stepped up for, then clears the state
  // so a reload does not replay it. Linking a new provider begins its own roundtrip, unlinking commits
  const resumeRef = useRef(false)
  useEffect(() => {
    if (resumeRef.current) return
    const navState = location.state as { resumeLink?: string; resumeUnlink?: string } | null
    if (!navState?.resumeLink && !navState?.resumeUnlink) return
    resumeRef.current = true
    navigate({ pathname: location.pathname, hash: location.hash }, { replace: true, state: null })

    if (navState.resumeLink) {
      const slug = navState.resumeLink
      beginOidcLink(slug)
        .then(({ authorization_url }) => {
          markOidcIntent({ flow: 'link' })
          window.location.assign(authorization_url)
        })
        .catch((error: Error) => setResumeError(error.message || 'Could not continue linking the provider.'))
    } else if (navState.resumeUnlink) {
      const identityId = navState.resumeUnlink
      withMinDelay(() => removeOidcIdentity(identityId))
        .then(() => refreshOidcIdentities())
        .catch((error: Error) => setResumeError(error.message || 'Could not remove the provider.'))
    }
  }, [location.state, location.pathname, location.hash, navigate, refreshOidcIdentities])

  // The section stays visible without providers so operators discover the feature, with the guidance
  // split between a server that offers none and one that failed to answer
  const configurationBroken = providers.isError || identities.isError
  const nothingConfigured = !isLoading && !configurationBroken && rows.length === 0

  // A password steps up through the modal, otherwise a linked provider re-confirms it is you
  const startLink = (row: ProviderRow) => {
    setResumeError(null)
    if (hasPassword) {
      setLinkTarget(row)
    } else {
      reauth.start({ kind: 'link', slug: row.slug })
    }
  }

  const startUnlink = (identity: OidcLinkedIdentity) => {
    setResumeError(null)
    if (hasPassword) {
      setRemoveTarget(identity)
    } else {
      reauth.start({ kind: 'unlink', identityId: identity.id })
    }
  }

  const confirmLink = async (credentials: StepUpCredentials) => {
    if (!linkTarget) return
    const { authorization_url } = await beginOidcLink(linkTarget.slug, credentials)

    // The browser leaves for the provider, so the callback needs to know this return links
    markOidcIntent({ flow: 'link' })
    window.location.assign(authorization_url)
  }

  const confirmRemove = async (credentials: StepUpCredentials) => {
    if (!removeTarget) return

    // Hold the modal's pending state to the shared minimum so a fast unlink does not flash
    await withMinDelay(() => removeOidcIdentity(removeTarget.id, credentials))
    setRemoveTarget(null)
    await refreshOidcIdentities()
  }

  return (
    <>
      {/* One row of the Security list for single sign-on, so it reads as a way to sign in. The providers sit
          inside it as a short list, each with its logo, what it's linked to and its button */}
      <div ref={sectionRef} className="settings-summary-group">
        <SettingsSummaryRow
          icon={<KeyRound size={16} />}
          title="Sign-in providers"
          detail="Sign in with an account you already have elsewhere, in place of your password."
        >
          {(nothingConfigured || configurationBroken || resumeError || rows.length > 0) && (
            <div className="space-y-3">
              {(nothingConfigured || configurationBroken) && (
                <p className="text-sm" style={{ color: 'var(--app-text-muted)' }}>
                  {configurationBroken
                    ? 'Sign-in providers could not be loaded, so the server configuration may be incomplete. '
                    : 'No sign-in providers are configured on this server. '}
                  <a
                    href={OIDC_SETUP_DOCS_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="app-inline-link font-medium underline underline-offset-2"
                    style={{ color: 'var(--app-accent)' }}
                  >
                    See the setup guide
                  </a>
                  .
                </p>
              )}

              {resumeError && (
                <p className="text-sm" style={{ color: 'var(--app-negative)' }}>
                  {resumeError}
                </p>
              )}

              {rows.length > 0 && (
                <ul className="settings-provider-list">
                  {rows.map((row) => (
                    <li key={row.slug} className="settings-provider-item">
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center" aria-hidden>
                        <ProviderMark name={row.displayName} logoUrl={row.logoUrl} size={18} />
                      </span>

                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-medium">{row.displayName}</p>
                          {row.identity && (
                            <span
                              className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                                row.slug === justLinkedSlug ? 'app-blink-thrice' : ''
                              }`}
                              style={LINKED_BADGE_STYLE}
                            >
                              Linked
                            </span>
                          )}
                        </div>
                        <ProviderRowDetail identity={row.identity} offered={row.offered} />
                        {row.identity && <ProviderLinkDates identity={row.identity} />}
                      </div>

                      {row.identity && (
                        <button
                          type="button"
                          className="app-secondary-button shrink-0"
                          disabled={reauth.busySlug !== null}
                          onClick={() => startUnlink(row.identity as OidcLinkedIdentity)}
                        >
                          Unlink
                        </button>
                      )}

                      {!row.identity && row.offered && (
                        <button
                          type="button"
                          className="app-secondary-button shrink-0"
                          disabled={reauth.busySlug !== null}
                          onClick={() => startLink(row)}
                        >
                          Link
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </SettingsSummaryRow>
      </div>

      <StepUpModal
        open={linkTarget !== null}
        title={`Link ${linkTarget?.displayName ?? 'provider'}`}
        description="Confirm it's you before continuing to the provider."
        requirePassword
        confirmLabel="Continue"
        allowPasskey
        onClose={() => setLinkTarget(null)}
        onVerify={confirmLink}
      />

      <StepUpModal
        open={removeTarget !== null}
        title={`Remove ${removeTarget?.provider_display_name ?? 'provider'}`}
        description="Confirm it's you to remove this sign-in provider."
        requirePassword
        confirmLabel="Remove"
        danger
        allowPasskey
        onClose={() => setRemoveTarget(null)}
        onVerify={confirmRemove}
      />

      <ProviderReauthModal
        open={reauth.chooserOpen}
        providers={reauth.linkedProviders}
        busySlug={reauth.busySlug}
        onChoose={reauth.chooseProvider}
        onClose={reauth.closeChooser}
      />
    </>
  )
}
