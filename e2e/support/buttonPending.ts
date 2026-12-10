/**
 * Pressing a submit button whose request is held and reading where it rests while pending and after the
 * request fails: a label that gives way to a spinner, or an icon that does
 */

import { expect, type Locator, type Page } from '@playwright/test'

import { API_BASE_URL } from './target'

// The 40px circle a submit button shrinks to while its request is in flight
export const CIRCLE_WIDTH = 40

// A pixel of slack for a width measured in fractions of a pixel
const WIDTH_TOLERANCE = 1

// The most, in px, the content or the spinner may sit off the button's middle. An icon beside text sits a
// pixel or so off through its own alignment
const CENTRE_TOLERANCE = 2

// How a button reads once its content has stopped changing. A layer that is not drawn reads null
interface LabelState {
  width: number
  label: number | null
  spinner: number | null
}

/** What the button draws now: its width, the label's opacity and the spinner's opacity as a viewer sees them */
function readLabelState(button: Locator, label: string): Promise<LabelState> {
  return button.evaluate((node, text) => {
    const opacityWithin = (element: Element): number => {
      let opacity = 1
      for (let current: Element | null = element; current && current !== node; current = current.parentElement) {
        opacity *= Number(getComputedStyle(current).opacity)
      }
      return opacity
    }
    // The label is a text node, bare in the button or inside a layer of its own
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    let labelNode: Element | null = null
    for (let current = walker.nextNode(); current && !labelNode; current = walker.nextNode()) {
      if (current.textContent === text) labelNode = current.parentElement
    }
    const spinnerNode = node.querySelector('.app-spinner')
    return {
      width: Math.round(node.getBoundingClientRect().width),
      label: labelNode ? opacityWithin(labelNode) : null,
      spinner: spinnerNode ? opacityWithin(spinnerNode) : null,
    }
  }, label)
}

/** The footer's own box. It must not move while the button changes */
function readFooter(button: Locator): Promise<{ top: number; height: number }> {
  return button.evaluate((node) => {
    const box = node.parentElement!.getBoundingClientRect()
    return { top: box.top, height: box.height }
  })
}

/** Hold the request a form sends until `release` is called, then refuse it so the form stays open with its label back */
export async function holdThenRefuse(
  page: Page,
  method: string,
  path: string,
): Promise<{ release: () => void; sent: Promise<void> }> {
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  let markSent!: () => void
  const sent = new Promise<void>((resolve) => { markSent = resolve })
  await page.route(`${API_BASE_URL}${path}`, async (route) => {
    if (route.request().method() !== method) return route.fallback()
    markSent()
    await gate
    return route.fulfill({ status: 500, json: { detail: 'The server refused.' } })
  })
  return { release, sent }
}

/**
 * Wait until the button has stopped moving and nothing around it is scaled, since a dialogue scales in as
 * it opens. Two equal reads alone can both come before the scale begins on a busy page
 */
export async function settledWidth(button: Locator): Promise<number> {
  let previous = -1
  await expect.poll(async () => {
    const { width, isScaled } = await button.evaluate((node) => {
      let scaled = false
      for (let current: Element | null = node; current; current = current.parentElement) {
        const transform = getComputedStyle(current).transform
        const matrix = new DOMMatrix(transform === 'none' ? undefined : transform)
        if (matrix.a !== 1 || matrix.d !== 1) scaled = true
      }
      return { width: node.getBoundingClientRect().width, isScaled: scaled }
    })
    const settled = !isScaled && Math.abs(width - previous) < 0.01
    previous = width
    return settled
  }).toBe(true)
  return previous
}

/**
 * Press a submit button whose request is held, check it rests as a spinner in a circle, then release the
 * refusal and check the label and width come back, once with motion and once without. Under reduced motion
 * the swap is made in the render that disables the button, so it is read at once rather than waited for
 */
export async function checkSubmitTransition(
  page: Page,
  button: Locator,
  label: string,
  request: { method: string; path: string },
  press: () => Promise<void> = () => button.click(),
  // A button that leaves the page when its request is refused has no way back to check, and runs one
  // round of motion per call, since the page is reached again for the next
  options: { returns?: boolean; motions?: Array<'no-preference' | 'reduce'> } = {},
): Promise<void> {
  const { returns = true, motions = ['no-preference', 'reduce'] } = options
  const restingWidth = await settledWidth(button)
  // A button already as narrow as its circle would pass the pending check without shrinking
  expect(restingWidth).toBeGreaterThan(CIRCLE_WIDTH + WIDTH_TOLERANCE)

  for (const reducedMotion of motions) {
    await page.emulateMedia({ reducedMotion })
    const held = await holdThenRefuse(page, request.method, request.path)
    const expectState = async (expected: LabelState) => {
      if (reducedMotion === 'reduce') expect(await readLabelState(button, label)).toEqual(expected)
      else await expect.poll(() => readLabelState(button, label)).toEqual(expected)
    }
    const footerBefore = await readFooter(button)

    await press()
    await held.sent
    await expect(button).toBeDisabled()
    await expect(button).toHaveAccessibleName(label)
    await expectState({ width: CIRCLE_WIDTH, label: null, spinner: 1 })
    // Only the first round starts without an error in the footer. Each later round starts with the error the
    // round before it left there
    if (reducedMotion === 'no-preference') {
      const footer = await readFooter(button)
      expect(footer.top).toBeCloseTo(footerBefore.top, 0)
      expect(footer.height).toBeCloseTo(footerBefore.height, 0)
    }

    if (!returns) {
      await page.unroute(`${API_BASE_URL}${request.path}`)
      continue
    }

    // The request fails and the label comes back
    held.release()
    await expect(button).toBeEnabled()
    await expectState({ width: Math.round(restingWidth), label: 1, spinner: null })
    await expect(button).toHaveAccessibleName(label)
    await page.unroute(`${API_BASE_URL}${request.path}`)
  }
}

// How an icon button reads once its content has stopped changing. `off` is how far, in px, the idle content's
// or the spinner's vertical centre sits from the button's
interface IconState {
  icon: number | null
  spinner: number | null
  off: number
}

/**
 * Press a button whose icon gives way to the spinner while its request is held, and check the spinner rests
 * in the icon's place, then that the icon comes back once the request fails, once with motion and once
 * without. Under reduced motion the swap is made in the render that disables the button, so it is read at once
 */
export async function checkIconSwap(
  page: Page,
  button: Locator,
  request: { method: string; path: string },
  press: () => Promise<void> = () => button.click(),
  // Finds the idle content inside the button: its icon, or the label given for a button with no icon
  content = 'svg',
  // A button that stays enabled while pending marks its request with aria-busy instead
  options: { staysEnabled?: boolean } = {},
): Promise<void> {
  // The opacity of each layer as a viewer sees it, through the layers it sits in, or null while nothing
  // matches, so a wait for full opacity is not met by an element that has not been drawn yet or has left
  const read = () => button.evaluate((node, idle): IconState => {
    const opacityWithin = (element: Element | null): number | null => {
      if (!element) return null
      let opacity = 1
      for (let current: Element | null = element; current && current !== node; current = current.parentElement) {
        opacity *= Number(getComputedStyle(current).opacity)
      }
      return opacity
    }
    const box = node.getBoundingClientRect()
    const middle = box.top + box.height / 2
    const idleNode = node.querySelector(idle)
    const spinnerNode = node.querySelector('.app-spinner')
    const off = [idleNode, spinnerNode].reduce((worst, element) => {
      if (!element) return worst
      const inner = element.getBoundingClientRect()
      return Math.max(worst, Math.abs(inner.top + inner.height / 2 - middle))
    }, 0)
    return { icon: opacityWithin(idleNode), spinner: opacityWithin(spinnerNode), off }
  }, content)

  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    await page.emulateMedia({ reducedMotion })
    const held = await holdThenRefuse(page, request.method, request.path)
    const expectState = async (expected: Pick<IconState, 'icon' | 'spinner'>) => {
      if (reducedMotion === 'reduce') {
        const state = await read()
        expect({ icon: state.icon, spinner: state.spinner }).toEqual(expected)
        expect(state.off, 'px the content or spinner sits off the button centre').toBeLessThan(CENTRE_TOLERANCE)
      } else {
        await expect.poll(async () => {
          const state = await read()
          return { icon: state.icon, spinner: state.spinner, centred: state.off < CENTRE_TOLERANCE }
        }).toEqual({ ...expected, centred: true })
      }
    }

    await press()
    await held.sent
    if (options.staysEnabled) await expect(button).toHaveAttribute('aria-busy', 'true')
    else await expect(button).toBeDisabled()
    await expectState({ icon: null, spinner: 1 })

    held.release()
    if (options.staysEnabled) await expect(button).toHaveAttribute('aria-busy', 'false')
    else await expect(button).toBeEnabled()
    await expectState({ icon: 1, spinner: null })
    await page.unroute(`${API_BASE_URL}${request.path}`)
  }
}
