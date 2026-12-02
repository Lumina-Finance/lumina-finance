/**
 * Covers the Reapply updated rules control in the offer under the block's first line
 *
 * These tests catch a control that can be pressed again while its press runs, one that stays live
 * while Approve all runs, a busy mark showing on the control that only waits, and a control that held
 * off by disabling itself. A disabled control drops keyboard focus. They also catch the offer drawn as
 * a bare link on a phone, where it takes a line of its own, or as a button beside the sentence. The
 * width it keeps while its press runs is measured in the browser
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ApplyRulesButton } from '@/components/transactions/bank-review/ApplyRulesButton'

const screen = vi.hoisted(() => ({ sharesLine: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useMediaQuery: () => screen.sharesLine }))
// A press calls the button as a function, outside any render, so the read-only reason it reads is fixed here
vi.mock('@/hooks/useReadOnlyReason', () => ({ useReadOnlyReason: () => null }))

beforeEach(() => {
  screen.sharesLine = true
})

function element(state: { isApplying?: boolean; isHeldOff?: boolean; onApply?: () => void } = {}) {
  return createElement(ApplyRulesButton, { isApplying: false, isHeldOff: false, onApply: () => {}, ...state })
}

function render(state: { isApplying?: boolean; isHeldOff?: boolean } = {}): string {
  return renderToStaticMarkup(element(state))
}

/** Presses the control as rendered, through its click handler */
function press(state: { isApplying?: boolean; isHeldOff?: boolean }, onApply: () => void) {
  const button = ApplyRulesButton({ isApplying: false, isHeldOff: false, onApply, ...state })
  button.props.onClick()
}

describe('the Reapply updated rules button', () => {
  it('is live and not busy when nothing runs', () => {
    const markup = render()
    const onApply = vi.fn()
    press({}, onApply)

    expect(markup).toContain('>Reapply updated rules<')
    expect(markup).toContain('aria-busy="false"')
    expect(markup).toContain('aria-disabled="false"')
    expect(onApply).toHaveBeenCalledOnce()
  })

  it('is held off, never disabled, and marked busy while its press runs', () => {
    const markup = render({ isApplying: true })
    const onApply = vi.fn()
    press({ isApplying: true }, onApply)

    expect(markup).toContain('aria-disabled="true"')
    expect(markup).not.toMatch(/<button[^>]* disabled=""/)
    expect(markup).toContain('aria-busy="true"')
    expect(onApply).not.toHaveBeenCalled()
  })

  it('is held off and not marked busy while Approve all runs', () => {
    const markup = render({ isHeldOff: true })
    const onApply = vi.fn()
    press({ isHeldOff: true }, onApply)

    expect(markup).toContain('aria-disabled="true"')
    expect(markup).not.toMatch(/<button[^>]* disabled=""/)
    expect(markup).toContain('aria-busy="false"')
    expect(onApply).not.toHaveBeenCalled()
  })

  it('is a link at the end of the line beside the sentence', () => {
    const markup = render()

    expect(markup).toContain('app-inline-link')
    expect(markup).not.toContain('app-secondary-button')
  })

  it('is a button across the tint on a phone, drawn as Approve all is', () => {
    screen.sharesLine = false
    const markup = render()

    expect(markup).toContain('app-secondary-button')
    expect(markup).toContain('w-full')
    expect(markup).not.toContain('app-inline-link')
  })
})
