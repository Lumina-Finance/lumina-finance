/**
 * Guards the section the Settings navigation shows as current once the page is scrolled as far as it goes.
 * The last sections are short, so the page cannot scroll the last one up to the line where a section counts
 * as reached, and the navigation used to fall back to the section before the one the reader chose
 */
import { describe, expect, it } from 'vitest'
import { pickActiveSection, type SectionPosition } from '@/pages/settings/utils/activeSection'

const ACTIVATION_LINE = 256

// The page scrolled as far as it goes: Import rules has passed the line, and Tax-advantaged categories,
// below it, is too short to be scrolled up to it
const AT_END: SectionPosition[] = [
  { id: 'profile', top: -1400 },
  { id: 'tags', top: -300 },
  { id: 'import-rules', top: 120 },
  { id: 'tax-advantaged-categories', top: 480 },
]

describe('pickActiveSection', () => {
  it('picks the last section whose top has reached the line, away from the end of the page', () => {
    const sections: SectionPosition[] = [
      { id: 'profile', top: -900 },
      { id: 'tags', top: 200 },
      { id: 'import-rules', top: 700 },
    ]

    expect(pickActiveSection(sections, ACTIVATION_LINE, false, null)).toBe('tags')
  })

  it('picks the first section while none has reached the line', () => {
    const sections: SectionPosition[] = [
      { id: 'profile', top: 300 },
      { id: 'tags', top: 900 },
    ]

    expect(pickActiveSection(sections, ACTIVATION_LINE, false, null)).toBe('profile')
  })

  it('keeps the chosen section when the page is at its end and cannot bring that section to the line', () => {
    expect(pickActiveSection(AT_END, ACTIVATION_LINE, true, 'tax-advantaged-categories')).toBe(
      'tax-advantaged-categories',
    )
  })

  it('keeps a chosen section that is not the last when the page is at its end', () => {
    expect(pickActiveSection(AT_END, ACTIVATION_LINE, true, 'import-rules')).toBe('import-rules')
  })

  it('picks the last section when the page is at its end and nothing was chosen, as after a scroll with the wheel', () => {
    expect(pickActiveSection(AT_END, ACTIVATION_LINE, true, null)).toBe('tax-advantaged-categories')
  })

  it('ignores a chosen section the page does not show, as with Bank connections where it is left out', () => {
    expect(pickActiveSection(AT_END, ACTIVATION_LINE, true, 'bank-connections')).toBe('tax-advantaged-categories')
  })

  it('goes by the scroll position and not the chosen section when the page is scrolled less than its end', () => {
    expect(pickActiveSection(AT_END, ACTIVATION_LINE, false, 'tax-advantaged-categories')).toBe('import-rules')
  })

  it('answers nothing for a page with no sections', () => {
    expect(pickActiveSection([], ACTIVATION_LINE, true, null)).toBeUndefined()
    expect(pickActiveSection([], ACTIVATION_LINE, false, null)).toBeUndefined()
  })
})
