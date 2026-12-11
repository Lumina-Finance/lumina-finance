import { expect, test, type Locator } from '@playwright/test'

import { finishImport, undoImport, UNDO_SIZES } from '../support/import-undo'

// Runs on desktop only: each test sets the widths it checks itself

/** The button's width and right edge, which a jump in its size would change */
async function measure(button: Locator) {
  const box = await button.boundingBox()
  return { width: Math.round(box!.width * 10) / 10, right: Math.round((box!.x + box!.width) * 10) / 10 }
}

/** The opacity of the button's Commit import label as a viewer sees it */
function labelOpacity(button: Locator) {
  return button.evaluate((node) => {
    const label = [...node.querySelectorAll('span')].find((span) => span.textContent === 'Commit import')
    return label ? Number(getComputedStyle(label).opacity) : 1
  })
}

for (const size of UNDO_SIZES) {
  for (const input of ['mouse', 'keyboard'] as const) {
    for (const motion of ['no-preference', 'reduce'] as const) {
      test(`brings Imported back as Commit import in the one size after an undo by ${input} at ${size.width}x${size.height}, with motion ${motion}`, async ({ page, request }) => {
        await page.emulateMedia({ reducedMotion: motion })
        const imported = await finishImport(page, request, size)
        const before = await measure(imported)

        await undoImport(page, input)
        const commit = page.getByRole('button', { name: 'Commit import', exact: true })
        await expect(commit).toBeEnabled()

        // Under reduced motion the label is swapped in the render that enables the button, so it is read at
        // once. With motion it is read once the label has settled
        if (motion === 'reduce') {
          expect(await measure(commit)).toEqual(before)
          expect(await labelOpacity(commit)).toBe(1)
        } else {
          await expect.poll(() => measure(commit)).toEqual(before)
          await expect.poll(() => labelOpacity(commit)).toBe(1)
        }
      })
    }
  }
}
