import { Link } from 'react-router'
import {
  BANK_CONNECTIONS_SETTINGS_PATH,
  SECURITY_SETTINGS_PATH,
  TWO_FACTOR_REQUIRED_REASON,
} from '@/components/bank-link-flow/constants'

type SettingsLinkProps = {
  /** Runs as the link is followed, for a dialogue that should close on the way to Settings */
  onNavigate?: () => void
}

const SETTINGS_LINK_CLASS =
  'app-inline-link font-medium whitespace-nowrap underline underline-offset-2 transition-control'

/** A link to where connections are added, in the app's inline link style */
export function BankConnectionsLink({ onNavigate }: SettingsLinkProps) {
  return (
    <Link
      to={BANK_CONNECTIONS_SETTINGS_PATH}
      className={SETTINGS_LINK_CLASS}
      style={{ color: 'var(--app-accent)' }}
      onClick={onNavigate}
    >
      Open bank connections
    </Link>
  )
}

/** A link to where two-factor sign-in is set up, in the app's inline link style */
export function SecuritySettingsLink({ onNavigate }: SettingsLinkProps) {
  return (
    <Link
      to={SECURITY_SETTINGS_PATH}
      className={SETTINGS_LINK_CLASS}
      style={{ color: 'var(--app-accent)' }}
      onClick={onNavigate}
    >
      Set up two-factor sign-in
    </Link>
  )
}

/**
 * The link that fixes what holds every bank action back: Security for two-factor sign-in, and Bank
 * connections while bank sync isn't set up on the server
 */
export function BankSyncHoldLink({ reason, onNavigate }: SettingsLinkProps & { reason: string }) {
  return reason === TWO_FACTOR_REQUIRED_REASON ? (
    <SecuritySettingsLink onNavigate={onNavigate} />
  ) : (
    <BankConnectionsLink onNavigate={onNavigate} />
  )
}

type BankSyncHoldProps = SettingsLinkProps & {
  /** The id the held-back button names as its description, so the tooltip and the page say the same text */
  id: string

  /** What holds every bank action back, as `findBankSyncHoldReason` gives it */
  reason: string
  className?: string
}

/**
 * Prints why a bank action is held back, with the way to Settings that fixes it. It stays on the page,
 * since nothing about it passes until the user sets up two-factor sign-in or someone sets bank sync up
 */
export function BankSyncHold({ id, reason, className, onNavigate }: BankSyncHoldProps) {
  return (
    <p id={id} className={className ? `text-sm ${className}` : 'text-sm'} style={{ color: 'var(--app-text-muted)' }}>
      {reason} <BankSyncHoldLink reason={reason} onNavigate={onNavigate} />
    </p>
  )
}
