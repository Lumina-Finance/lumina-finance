import type { SettingsSectionId } from '@/pages/settings/settingsNavigation'

/** A section that is on the page, with how far its top sits from the top of the window */
export interface SectionPosition {
  id: SettingsSectionId
  top: number
}

/**
 * Picks the section the navigation shows as current
 *
 * It is the last section whose top has reached the activation line, or the first when none has. The
 * last sections can be too short for the page to scroll one of them up to that line, so once the page is
 * scrolled as far as it goes the answer changes: the section the reader chose from the navigation stays
 * current when there is one, and the last section is current otherwise
 *
 * @param sections - The sections on the page, in the order the page draws them
 * @param activationLine - How far from the top of the window a section's top counts as reached
 * @param isAtPageEnd - Whether the page is scrolled as far as it goes
 * @param chosenId - The section the reader chose from the navigation, until they scroll themselves
 */
export function pickActiveSection(
  sections: readonly SectionPosition[],
  activationLine: number,
  isAtPageEnd: boolean,
  chosenId: SettingsSectionId | null,
): SettingsSectionId | undefined {
  if (isAtPageEnd) {
    if (chosenId !== null && sections.some(({ id }) => id === chosenId)) return chosenId
    return sections.at(-1)?.id
  }

  let active = sections[0]?.id
  for (const { id, top } of sections) {
    if (top > activationLine) break
    active = id
  }
  return active
}
