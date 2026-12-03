/**
 * Tests the width an eased element is measured at, so a rewrite catches a width rounded to a whole pixel. A button
 * resting at 159.5px would then ease towards 160px and step back when the ease ends. It also catches a width read
 * from the styles of an element that is not drawn
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { laidOutWidth } from '@/hooks/useEasedWidth'

// The unit tests run without a browser, so the element is the two things the width read asks of it
function element(options: { drawn: boolean; offsetWidth: number }): HTMLElement {
  return {
    offsetWidth: options.offsetWidth,
    getClientRects: () => (options.drawn ? [{}] : []),
  } as unknown as HTMLElement
}

function styled(values: Partial<CSSStyleDeclaration>) {
  vi.stubGlobal('getComputedStyle', () => ({
    width: '',
    boxSizing: 'border-box',
    paddingLeft: '0px',
    paddingRight: '0px',
    borderLeftWidth: '0px',
    borderRightWidth: '0px',
    ...values,
  }))
}

describe('laid out width', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps the fraction of the width the element is laid out at', () => {
    styled({ width: '159.5px' })
    expect(laidOutWidth(element({ drawn: true, offsetWidth: 160 }))).toBe(159.5)
  })

  it('adds the padding and border of an element that sizes its content', () => {
    styled({
      width: '100.5px',
      boxSizing: 'content-box',
      paddingLeft: '8px',
      paddingRight: '8px',
      borderLeftWidth: '1px',
      borderRightWidth: '1px',
    })
    expect(laidOutWidth(element({ drawn: true, offsetWidth: 119 }))).toBe(118.5)
  })

  it('falls back to the rounded width where the style gives no pixels', () => {
    styled({ width: 'auto' })
    expect(laidOutWidth(element({ drawn: true, offsetWidth: 160 }))).toBe(160)
  })

  it('reads an element that is not drawn as having no width, whatever its styles say', () => {
    styled({ width: '40px' })
    expect(laidOutWidth(element({ drawn: false, offsetWidth: 0 }))).toBe(0)
  })
})
