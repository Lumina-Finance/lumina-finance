import { Lock, Mail } from 'lucide-react'
import type React from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PasswordRequirements } from '@/components/PasswordRequirements'
import SettingsCard from '@/pages/settings/components/Card'
import SettingsField from '@/pages/settings/components/Field'
import SettingsSectionHeader from '@/pages/settings/components/SectionHeader'
import EndOtherSessionsControls from '@/pages/settings/components/security-section/EndOtherSessionsControls'
import MultiFactorControls from '@/pages/settings/components/security-section/MultiFactorControls'
import { SetPasswordControls } from '@/pages/settings/components/security-section/SetPasswordControls'
import SignInProviderControls from '@/pages/settings/components/security-section/SignInProviderControls'
import { SettingsSummaryRow } from '@/pages/settings/components/security-section/SummaryRow'
import type { PasswordFormState } from '@/pages/settings/hooks/useSecuritySettingsForm'

const EMAIL_ERROR_ID = 'security-email-error'

/** What the Email field needs from the page: its text, why it is refused, and where its events go */
export type SecurityEmailField = {
  value: string
  error: string | null
  onChange: (value: string) => void
  onBlur: () => void
}

interface SecuritySectionProps {
  email: SecurityEmailField
  form: PasswordFormState
  onFieldChange: <K extends keyof PasswordFormState>(key: K, value: string) => void
  newPasswordValid: boolean
  confirmMatches: boolean
  // False for an account created through a provider, which sets a first password instead of changing one
  hasPassword: boolean
  // True while the email or password differs from what is saved
  dirty: boolean
  // Discard and Save for the card's drafts, left out while a passwordless account has none changed
  actions: React.ReactNode
}

/**
 * Renders the Security list: the account email and password, each opening its fields on request, then
 * multi-factor authentication, the sign-in providers and signing out other devices, one row each
 *
 * A passwordless account sets a first password in place of the change-password fields
 */
export default function SecuritySection({
  email,
  form,
  onFieldChange,
  newPasswordValid,
  confirmMatches,
  hasPassword,
  dirty,
  actions,
}: SecuritySectionProps) {
  const showRules = form.newPassword.length > 0
  const showMismatch = form.confirmPassword.length > 0 && !confirmMatches
  const [emailOpen, setEmailOpen] = useState(false)
  const [passwordOpen, setPasswordOpen] = useState(false)
  const emailInputRef = useRef<HTMLInputElement>(null)
  const passwordInputRef = useRef<HTMLInputElement>(null)

  // Saving or discarding leaves nothing to edit, so the rows close again
  const wasDirtyRef = useRef(dirty)
  useEffect(() => {
    if (wasDirtyRef.current && !dirty) {
      setEmailOpen(false)
      setPasswordOpen(false)
    }
    wasDirtyRef.current = dirty
  }, [dirty])

  // A refused email keeps its field in view, so the reason is never hidden
  const showsEmail = emailOpen || email.error !== null
  // The field a row's button just opened takes the focus as soon as it is drawn, before anything else runs, so
  // a later frame can never pull the focus away from a field the user has moved on to
  const focusNextRef = useRef<React.RefObject<HTMLInputElement | null> | null>(null)
  useLayoutEffect(() => {
    focusNextRef.current?.current?.focus()
    focusNextRef.current = null
  })

  const toggle = (open: boolean, setOpen: (open: boolean) => void, input: React.RefObject<HTMLInputElement | null>) => {
    setOpen(!open)
    if (!open) focusNextRef.current = input
  }

  return (
    <section id="security">
      <SettingsSectionHeader
        title="Security"
        description="Manage your account email, password, and two-factor authentication."
      />

      {/* Every part of Security is one short row: an icon, its name and state, and one button. The email and
          password fields open inside their rows only when asked for, so the list starts short and even */}
      <SettingsCard>
        <div className="settings-summary">
          <SettingsSummaryRow
            icon={<Mail size={16} />}
            title="Email"
            detail={<span className="block truncate">{email.value}</span>}
            action={
              !(showsEmail && dirty) && (
                <button
                  type="button"
                  className="app-secondary-button shrink-0"
                  aria-expanded={showsEmail}
                  aria-controls="security-email-fields"
                  onClick={() => toggle(showsEmail, setEmailOpen, emailInputRef)}
                >
                  {showsEmail ? 'Close' : 'Edit'}
                </button>
              )
            }
          >
            {showsEmail && (
              <div id="security-email-fields" className="space-y-6">
                <div className="settings-email-field">
                  <SettingsField label="Email" htmlFor="security-email" error={email.error} errorId={EMAIL_ERROR_ID}>
                    <input
                      ref={emailInputRef}
                      id="security-email"
                      className={`app-input ${email.error ? 'app-input-error' : ''}`}
                      type="email"
                      autoComplete="email"
                      aria-invalid={email.error ? true : undefined}
                      aria-describedby={email.error ? EMAIL_ERROR_ID : undefined}
                      value={email.value}
                      onChange={(e) => email.onChange(e.target.value)}
                      onBlur={email.onBlur}
                    />
                  </SettingsField>
                </div>
                {!passwordOpen && actions}
              </div>
            )}
          </SettingsSummaryRow>

          {hasPassword ? (
            <SettingsSummaryRow
              icon={<Lock size={16} />}
              title="Password"
              detail="Set, and used with your email to sign in"
              action={
                !(passwordOpen && dirty) && (
                  <button
                    type="button"
                    className="app-secondary-button shrink-0"
                    aria-expanded={passwordOpen}
                    aria-controls="security-password-fields"
                    onClick={() => toggle(passwordOpen, setPasswordOpen, passwordInputRef)}
                  >
                    {passwordOpen ? 'Close' : 'Change'}
                  </button>
                )
              }
            >
              {passwordOpen && (
                <div id="security-password-fields" className="space-y-6">
                  <div className="settings-field-grid settings-field-grid-max-3">
                    <SettingsField label="Current password" htmlFor="security-current-password">
                      <input
                        ref={passwordInputRef}
                        id="security-current-password"
                        className="app-input"
                        type="password"
                        autoComplete="current-password"
                        value={form.currentPassword}
                        onChange={(e) => onFieldChange('currentPassword', e.target.value)}
                      />
                    </SettingsField>

                    <SettingsField label="New password" htmlFor="security-new-password">
                      <input
                        id="security-new-password"
                        className="app-input"
                        type="password"
                        autoComplete="new-password"
                        aria-invalid={form.newPassword.length > 0 && !newPasswordValid}
                        value={form.newPassword}
                        onChange={(e) => onFieldChange('newPassword', e.target.value)}
                      />
                      <PasswordRequirements password={form.newPassword} visible={showRules} />
                    </SettingsField>

                    <SettingsField label="Confirm new password" htmlFor="security-confirm-password">
                      <input
                        id="security-confirm-password"
                        className="app-input"
                        type="password"
                        autoComplete="new-password"
                        aria-invalid={showMismatch}
                        value={form.confirmPassword}
                        onChange={(e) => onFieldChange('confirmPassword', e.target.value)}
                      />
                      {showMismatch && (
                        <span className="block text-xs" style={{ color: 'var(--app-negative)' }}>
                          Passwords do not match
                        </span>
                      )}
                    </SettingsField>
                  </div>
                  {actions}
                </div>
              )}
            </SettingsSummaryRow>
          ) : (
            <SettingsSummaryRow icon={<Lock size={16} />} title="Password" detail="Not set yet">
              <SetPasswordControls />
            </SettingsSummaryRow>
          )}

          <MultiFactorControls hasPassword={hasPassword} />
          <SignInProviderControls />
          <EndOtherSessionsControls hasPassword={hasPassword} />
        </div>
      </SettingsCard>
    </section>
  )
}
