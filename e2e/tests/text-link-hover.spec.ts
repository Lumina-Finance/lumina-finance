import { expect, test, type Locator, type Page } from '@playwright/test'

import { createAccount, signUpUser } from '../support/api'
import { logInViaApi, openPage, readSettledBox } from '../support/app'
import { withBlankPage } from '../support/blankPage'

// Runs on desktop only: a link's hover look doesn't change with the screen's width

/**
 * Guards every underlined text link taking the same hover look: no underline at rest, and under the pointer
 * a 1px underline across the text, gone again once the pointer leaves. Anchors, router links and the
 * buttons that read as links used to react differently, some with no hover look at all
 */

type Extent = { left: number; right: number } | null

/** Screenshots the link with room around it, so the drawn underline is in the frame */
async function shoot(page: Page, link: Locator): Promise<Buffer> {
  const box = (await link.boundingBox())!
  return page.screenshot({ clip: { x: box.x - 8, y: box.y - 4, width: box.width + 16, height: box.height + 10 } })
}

/**
 * The first and last pixel that differ from the reference frame in the underline's row, which is where the
 * underline has been drawn. The underline's row is the one with the most changed pixels once the line is
 * whole
 */
async function drawnExtent(page: Page, rest: Buffer, frame: Buffer, row?: number): Promise<{ extent: Extent; row: number }> {
  return withBlankPage(page, (blank) => blank.evaluate(async ({ before, after, wanted }) => {
    const decode = async (base64: string) => {
      const image = new Image()
      image.src = `data:image/png;base64,${base64}`
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.width
      canvas.height = image.height
      const context = canvas.getContext('2d')!
      context.drawImage(image, 0, 0)
      return context.getImageData(0, 0, image.width, image.height)
    }
    const [a, b] = await Promise.all([decode(before), decode(after)])
    const changedAt = (x: number, y: number) => {
      const i = (y * a.width + x) * 4
      return Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]) > 30
    }
    const counts = Array.from({ length: a.height }, (_, y) => Array.from({ length: a.width }, (_, x) => changedAt(x, y)).filter(Boolean).length)
    const y = wanted ?? counts.indexOf(Math.max(...counts))
    // The first and last changed pixel, since a descender of the same colour crosses the row and hides a few
    const columns = Array.from({ length: a.width }, (_, x) => x).filter((x) => changedAt(x, y))
    const best = columns.length >= 2 ? { left: columns[0], right: columns[columns.length - 1] } : null
    return { extent: best, row: y }
  }, { before: rest.toString('base64'), after: frame.toString('base64'), wanted: row ?? null }))
}

/** Expects the underline to be absent at rest, to span the label under the pointer, and to be gone after leaving */
async function expectUnderlineOnHover(page: Page, link: Locator): Promise<void> {
  // The page's own entrance moves the link, so every picture is taken once it has come to rest
  const { width } = await readSettledBox(link)
  const resting = await shoot(page, link)
  // How wide the drawn underline is against a reference frame, 0 where none is drawn
  const drawnWidth = async (reference: Buffer) => {
    const { extent } = await drawnExtent(page, reference, await shoot(page, link))
    return extent ? extent.right - extent.left : 0
  }

  // The hover colour of the text with no line under it, so a frame differs from it by the line alone. The
  // text takes its hover colour at once while this reference is taken
  await link.evaluate((node) => {
    node.style.setProperty('transition', 'none')
    node.style.setProperty('background-size', '0px 1px', 'important')
  })
  await link.hover()
  const rest = await shoot(page, link)
  await page.mouse.move(0, 0)
  await link.evaluate((node) => {
    node.style.removeProperty('background-size')
    node.style.removeProperty('transition')
  })

  // Under the pointer the underline ends up spanning the label
  await link.hover()
  await expect.poll(() => drawnWidth(rest), 'the underline under the hovered link').toBeGreaterThan(width * 0.8)

  // Once the pointer leaves it is gone
  await page.mouse.move(0, 0)
  await expect.poll(() => drawnWidth(resting), 'the underline after leaving').toBe(0)
}

async function expectAppearsAtOnce(page: Page, link: Locator): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const durations = await link.evaluate((node) => getComputedStyle(node).transitionDuration.split(/,\s*/))
  expect(durations.every((duration) => duration === '0s')).toBe(true)
  const rest = await shoot(page, link)
  await link.hover()
  const { extent } = await drawnExtent(page, rest, await shoot(page, link))
  expect(extent, 'the whole underline is there at once').not.toBeNull()
  expect(extent!.right - extent!.left).toBeGreaterThan((await link.boundingBox())!.width * 0.8)
}

test.describe('text links', () => {
  test('show an underline across the label on the login page\'s forgot password button', async ({ page }) => {
    await page.goto('/login')
    const link = page.getByRole('button', { name: 'Forgot password?', exact: true })
    await expect(link).toBeVisible()
    await expectUnderlineOnHover(page, link)
  })

  test('show an underline across the label on the account page\'s back link', async ({ page, request }) => {
    const user = await signUpUser(request)
    const account = await createAccount(request, user, { name: 'Link account' })
    await logInViaApi(page, user)
    await openPage(page, `/accounts/${account.id}`)
    // The loading placeholder draws its own back link and drops it once the account arrives. Measuring waits
    // for the account itself, so the link it measures is the one that stays
    await expect(page.getByRole('button', { name: 'Edit account', exact: true })).toBeVisible()

    const link = page.getByRole('link', { name: 'Back to accounts', exact: true })
    await expect(link).toBeVisible()
    await expectUnderlineOnHover(page, link)
  })

  test('show the whole underline at once under reduced motion', async ({ page }) => {
    await page.goto('/login')
    const link = page.getByRole('button', { name: 'Forgot password?', exact: true })
    await expect(link).toBeVisible()
    await expectAppearsAtOnce(page, link)
  })
})
