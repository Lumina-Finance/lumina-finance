import { expect, type Locator, type Page } from '@playwright/test'

/**
 * Opens the actions menu of a rule in the Import rules list with a mouse press, once a press can reach its button
 * and nothing is left to scroll
 *
 * @param section - The Import rules section of Settings
 * @param name - The rule's name in full
 * @returns The open menu
 */
export async function openRowMenu(page: Page, section: Locator, name: string): Promise<Locator> {
  const trigger = section.getByRole('button', { name: `Actions for ${name}`, exact: true })

  // The rows are on the page before the loading cover over them has faded. Playwright tries a press on a covered
  // button again and can scroll the page before a new try. That scroll closes the menu as the note below says
  await expect(section.getByRole('status', { name: 'Loading import rules' })).toHaveCount(0)

  // A menu closes on any scroll. A click that has to scroll its button into view first opens the menu in the
  // same frame. The browser delivers the scroll event with the next frame, and it then closes the menu. A person
  // scrolls first and presses after, so the scroll is made and shown before the press
  await trigger.scrollIntoViewIfNeeded()
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await trigger.click()
  return page.getByRole('menu', { name: `Actions for ${name}` })
}
