import type React from 'react'
import { FieldError } from '@/components/forms/FieldError'
import { PasswordRequirements } from '@/components/PasswordRequirements'
import SettingsCard from '@/pages/settings/components/Card'
import SettingsField from '@/pages/settings/components/Field'
import SettingsSectionHeader from '@/pages/settings/components/SectionHeader'
import EndOtherSessionsControls from '@/pages/settings/components/security-section/EndOtherSessionsControls'
import MultiFactorControls from '@/pages/settings/components/security-section/MultiFactorControls'
import { SetPasswordControls } from '@/pages/settings/components/security-section/SetPasswordControls'
import SignInProviderControls from '@/pages/settings/components/security-section/SignInProviderControls'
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
  // Discard and Save for the card's drafts, left out while a passwordless account has none changed
  actions: React.ReactNode
}

/**
 * Renders the editable account email and either the change-password form, with its live policy
 * checklist, or the set-a-first-password prompt for an account that signs in only through a provider
 */
export default function SecuritySection({
  email,
  form,
  onFieldChange,
  newPasswordValid,
  confirmMatches,
  hasPassword,
  actions,
}: SecuritySectionProps) {
  const showRules = form.newPassword.length > 0
  const showMismatch = form.confirmPassword.length > 0 && !confirmMatches

  return (
    <section id="security">
      <SettingsSectionHeader
        title="Security"
        description="Manage your account email, password, and two-factor authentication."
      />

      {/* Every part of Security is one row of the same shape: its name and a line on what it's for on the left,
          its fields or details in the middle, and its button on the right. The email and the password line up
          with the sign-in rows under them, so the section reads as one list */}
      <SettingsCard>
        <div className="settings-security-row">
          <div className="settings-line">
            <div className="settings-line-head">
              <label htmlFor="security-email" className="settings-line-label">
                Email
              </label>
              <p className="settings-line-detail">The address you sign in with.</p>
            </div>
            <div className="settings-field settings-line-span space-y-1.5">
              <FieldError message={email.error} id={EMAIL_ERROR_ID} className="min-w-0" />
              <input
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
            </div>
          </div>
        </div>

        <div className="settings-security-row">
          <div className="settings-line">
            <div className="settings-line-head">
              <h3 className="settings-line-label">Password</h3>
              <p className="settings-line-detail">
                {hasPassword ? 'Change the password you sign in with.' : 'This account has no password yet.'}
              </p>
            </div>
            <div className="settings-line-span space-y-6">
              {hasPassword ? (
                <div className="settings-field-grid settings-field-grid-max-3">
                  <SettingsField label="Current password" htmlFor="security-current-password">
                    <input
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
              ) : (
                <SetPasswordControls />
              )}

              {actions}
            </div>
          </div>
        </div>

        <div className="settings-security-row">
          <MultiFactorControls hasPassword={hasPassword} />
        </div>
        <div className="settings-security-row">
          <SignInProviderControls />
        </div>
        <div className="settings-security-row">
          <EndOtherSessionsControls hasPassword={hasPassword} />
        </div>
      </SettingsCard>
    </section>
  )
}
