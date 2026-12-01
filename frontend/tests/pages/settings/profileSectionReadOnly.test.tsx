/**
 * Covers the Profile section of Settings while the user may only read their data
 *
 * These tests catch the timezone staying changeable once the server says the data is read-only, and the
 * name and date format being held back with it, since the server still takes those
 */
import { describe, expect, it } from 'vitest'
import ProfileSection from '@/pages/settings/components/ProfileSection'
import { READ_ONLY_NOTICE, renderWithProfile } from '@tests/hooks/readOnlyFixtures'

function render(notice: typeof READ_ONLY_NOTICE | null) {
  return renderWithProfile(
    <ProfileSection
      user={{ first_name: 'Ada', last_name: null, email: 'ada@example.com', base_currency: 'CAD' }}
      form={{ first_name: 'Ada', last_name: '', tz: 'America/Toronto', date_format: 'month-day-year' }}
      onFieldChange={() => {}}
      firstNameValid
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
  it('holds the timezone back with the reason and leaves the name and date format open while the user may only read', () => {
    const markup = render(READ_ONLY_NOTICE)
    const timezone = tagWithId(markup, 'profile-timezone')

    expect(timezone).not.toBe('')
    expect(timezone).toMatch(/aria-disabled="true"|\sdisabled=""/)
    expect(timezone).toContain('aria-describedby=')
    expect(markup).toContain('Your data is read-only')
    expect(tagWithId(markup, 'profile-first-name')).not.toContain('disabled')
    expect(tagWithId(markup, 'profile-date-format')).not.toMatch(/aria-disabled="true"|\sdisabled=""/)
  })

  it('leaves the timezone changeable for a user who may change data', () => {
    const markup = render(null)

    expect(tagWithId(markup, 'profile-timezone')).not.toMatch(/aria-disabled="true"|\sdisabled=""/)
    expect(markup).not.toContain('Your data is read-only')
  })
})
