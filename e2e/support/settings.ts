import { expect, type Locator, type Page } from '@playwright/test'

/**
 * Opens the Security list's Email field, and the password fields unless the account has no password. Each
 * row shows only its state until its button is pressed
 */
export async function openSecurityFields(card: Locator, { password = true }: { password?: boolean } = {}): Promise<void> {
  await card.getByRole('button', { name: 'Edit', exact: true }).click()
  if (password) await card.getByRole('button', { name: 'Change', exact: true }).click()
}

/** The tab of a group of settings. A window from 1200px wide shows the tabs across the top of Settings */
export function getSettingsTab(page: Page, name: string): Locator {
  return page.getByRole('navigation', { name: 'Settings groups' }).getByRole('button', { name, exact: true })
}

/** The entry of a section in the list Settings opens on in a window narrower than 1200px */
export function getSettingsEntry(page: Page, name: string): Locator {
  return page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name, exact: true })
}

/**
 * Waits until a section starts at the top of the window, or as near to it as the end of the page lets it,
 * where a link to it leaves it
 */
export async function expectSectionAtTop(page: Page, section: Locator): Promise<void> {
  await expect
    .poll(
      async () => {
        const top = Math.round((await section.boundingBox())?.y ?? -1)
        const scrollLeft = await page.evaluate(() => {
          const root = document.documentElement
          return root.scrollHeight - root.clientHeight - window.scrollY
        })
        return top === 0 || (top > 0 && scrollLeft <= 1)
      },
      { message: 'the section sits at the top of the window' },
    )
    .toBe(true)
}
