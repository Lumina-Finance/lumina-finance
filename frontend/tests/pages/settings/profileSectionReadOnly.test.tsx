/**
 * Covers the Profile section of Settings while the user may only read their data
 *
 * These tests catch the timezone or base currency staying changeable once the server says the data is
 * read-only, the name and date format being held back with them, since the server still takes those,
 * and a refused base currency not being marked on its own field
 */
import { describe, expect, it } from 'vitest'
import ProfileSection from '@/pages/settings/components/ProfileSection'
import { READ_ONLY_NOTICE, renderWithProfile } from '@tests/hooks/readOnlyFixtures'

function render(notice: typeof READ_ONLY_NOTICE | null, baseCurrencyError: string | null = null) {
  return renderWithProfile(
    <ProfileSection
      user={{ first_name: 'Ada', last_name: null }}
      form={{
        first_name: 'Ada',
        last_name: '',
        tz: 'America/Toronto',
        base_currency: 'CAD',
        date_format: 'month-day-year',
      }}
      onFieldChange={() => {}}
      firstNameValid
      baseCurrencyError={baseCurrencyError}
      userInformationActions={null}
    />,
    notice,
  )
}

/** The opening tag of the element with this id */
function tagWithId(markup: string, id: string): string {
  return new RegExp(`<[a-z]+\\b[^>]*\\bid="${id}"[^>]*>`).exec(markup)?.[0] ?? ''
}

describe('the profile section', () => {
  it('holds the timezone and base currency back with the reason and leaves the name and date format open while the user may only read', () => {
    const markup = render(READ_ONLY_NOTICE)

    for (const id of ['profile-timezone', 'profile-base-currency']) {
      const field = tagWithId(markup, id)
      expect(field).not.toBe('')
      expect(field).toMatch(/aria-disabled="true"|\sdisabled=""/)
      expect(field).toContain('aria-describedby=')
    }
    expect(markup).toContain('Your data is read-only')
    expect(tagWithId(markup, 'profile-first-name')).not.toContain('disabled')
    expect(tagWithId(markup, 'profile-date-format')).not.toMatch(/aria-disabled="true"|\sdisabled=""/)
  })

  it('leaves the timezone and base currency changeable for a user who may change data', () => {
    const markup = render(null)

    expect(tagWithId(markup, 'profile-timezone')).not.toMatch(/aria-disabled="true"|\sdisabled=""/)
    expect(tagWithId(markup, 'profile-base-currency')).not.toMatch(/aria-disabled="true"|\sdisabled=""/)
    expect(tagWithId(markup, 'profile-base-currency')).not.toContain('aria-invalid')
  })

  it("marks the base currency field with the server's reason when the server refuses it", () => {
    const reason = 'The base currency could not be changed'
    const markup = render(null, reason)
    const field = tagWithId(markup, 'profile-base-currency')

    expect(field).toContain('aria-invalid="true"')
    expect(field).toContain('profile-base-currency-error')
    expect(tagWithId(markup, 'profile-base-currency-error')).not.toBe('')
    expect(markup).toContain(reason)
    expect(markup).not.toContain('Your data is read-only')
  })
})
