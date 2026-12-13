import type React from 'react'
import { useCurrencies } from '@/api/currency'
import Dropdown from '@/components/dropdown/Dropdown'
import { FieldError } from '@/components/forms/FieldError'
import SettingsField from '@/pages/settings/components/Field'
import SettingsSectionHeader from '@/pages/settings/components/SectionHeader'
import SettingsCard from '@/pages/settings/components/Card'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import { buildDateFormatOptions } from '@/pages/settings/formatOptions'
import type { ProfileFormState } from '@/pages/settings/profileForm'
import { buildBaseCurrencyOptions } from '@/pages/settings/utils/profileForm'
import type { DateFormatSetting } from '@/utils/dateFormat'
import { buildTimezoneOptions } from '@/utils/timezoneOptions'

const PROFILE_TIMEZONE_FIELD_ID = 'profile-timezone'
const PROFILE_DATE_FORMAT_FIELD_ID = 'profile-date-format'
const PROFILE_BASE_CURRENCY_FIELD_ID = 'profile-base-currency'
const PROFILE_BASE_CURRENCY_ERROR_ID = 'profile-base-currency-error'

const TIMEZONES = Intl.supportedValuesOf('timeZone')

interface ProfileSectionProps {
  user: { first_name: string; last_name: string | null } | null
  form: ProfileFormState
  onFieldChange: <K extends keyof ProfileFormState>(key: K, value: ProfileFormState[K]) => void
  firstNameValid: boolean

  /** The server's reason for refusing the base currency the field shows, or null */
  baseCurrencyError: string | null
  userInformationActions: React.ReactNode
}

/**
 * Profile pane showing the signed-in person's initials and display name above the editable
 * name, timezone, date format and base currency fields
 */
export default function ProfileSection({
  user,
  form,
  onFieldChange,
  firstNameValid,
  baseCurrencyError,
  userInformationActions,
}: ProfileSectionProps) {
  const { data: currencies = [] } = useCurrencies()

  // The timezone decides which day is today for the user's data, and the base currency what every total is
  // converted into, so the server refuses both while they may only read it. The name and date format stay open
  const readOnlyReason = useReadOnlyReason()
  const initials = user ? `${user.first_name[0] ?? ''}${user.last_name?.[0] ?? ''}`.toUpperCase() : ''
  const displayName = user ? `${user.first_name}${user.last_name ? ` ${user.last_name}` : ''}` : ''

  return (
    <section id="profile">
      <SettingsSectionHeader title="Profile" description="Your name and localization defaults." />

      <div className="space-y-4">
        <SettingsCard>
          <div className="space-y-6">
            <div className="space-y-1">
              <h3 className="text-base font-semibold">User information</h3>
              <p className="text-sm" style={{ color: 'var(--app-text-muted)' }}>
                Your identity and localization defaults.
              </p>
            </div>

            <div className="flex items-center gap-4">
              <div
                className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full text-lg font-bold"
                style={{
                  background: 'linear-gradient(135deg, var(--app-avatar-start) 0%, var(--app-avatar-end) 100%)',
                  color: 'var(--app-avatar-text)',
                }}
              >
                {initials}
              </div>
              <div className="min-w-0 flex-1">
                <p className="font-medium truncate">{displayName}</p>
              </div>
            </div>

            <div className="grid gap-4 min-[1500px]:grid-cols-2">
              <SettingsField label="First name" htmlFor="profile-first-name">
                <input
                  id="profile-first-name"
                  className="app-input"
                  required
                  aria-invalid={!firstNameValid}
                  value={form.first_name}
                  onChange={(e) => onFieldChange('first_name', e.target.value)}
                />
              </SettingsField>
              <SettingsField label="Last name" htmlFor="profile-last-name">
                <input
                  id="profile-last-name"
                  className="app-input"
                  value={form.last_name}
                  onChange={(e) => onFieldChange('last_name', e.target.value)}
                />
              </SettingsField>
              <SettingsField label="Timezone" htmlFor={PROFILE_TIMEZONE_FIELD_ID}>
                <Dropdown
                  id={PROFILE_TIMEZONE_FIELD_ID}
                  options={buildTimezoneOptions(TIMEZONES, form.tz)}
                  value={form.tz}
                  onChange={(v) => onFieldChange('tz', v)}
                  searchable
                  searchPlaceholder="Search timezones..."
                  disabled={readOnlyReason !== null}
                  disabledReason={readOnlyReason ?? undefined}
                />
              </SettingsField>
              <SettingsField label="Date format" htmlFor={PROFILE_DATE_FORMAT_FIELD_ID}>
                <Dropdown
                  id={PROFILE_DATE_FORMAT_FIELD_ID}
                  options={buildDateFormatOptions()}
                  value={form.date_format}
                  onChange={(v) => onFieldChange('date_format', v as DateFormatSetting)}
                />
              </SettingsField>
              <SettingsField
                label="Base currency"
                htmlFor={PROFILE_BASE_CURRENCY_FIELD_ID}
                labelAccessory={
                  <FieldError
                    message={baseCurrencyError}
                    id={PROFILE_BASE_CURRENCY_ERROR_ID}
                    className="ml-auto min-w-0 shrink"
                  />
                }
                hint="Totals and insights are shown in this currency."
              >
                <Dropdown
                  id={PROFILE_BASE_CURRENCY_FIELD_ID}
                  options={buildBaseCurrencyOptions(currencies, form.base_currency)}
                  value={form.base_currency}
                  onChange={(v) => onFieldChange('base_currency', v)}
                  searchable
                  searchPlaceholder="Search currencies…"
                  hasError={baseCurrencyError !== null}
                  describedBy={baseCurrencyError ? PROFILE_BASE_CURRENCY_ERROR_ID : undefined}
                  disabled={readOnlyReason !== null}
                  disabledReason={readOnlyReason ?? undefined}
                />
              </SettingsField>
            </div>

            {userInformationActions}
          </div>
        </SettingsCard>
      </div>
    </section>
  )
}
