/**
 * Covers the Reapply updated rules control while the user may only read their data
 *
 * These tests catch the control staying live once the server says the data is read-only, a press that
 * still starts the rules, and the control held back for a user who may change their data. The reason is
 * fixed through the hook, since a press calls the control as a function outside any render
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const person = vi.hoisted(() => ({ reason: null as string | null }))
vi.mock('@/hooks/useMediaQuery', () => ({ useMediaQuery: () => true }))
vi.mock('@/hooks/useReadOnlyReason', () => ({ useReadOnlyReason: () => person.reason }))

import { ApplyRulesButton } from '@/components/transactions/bank-review/ApplyRulesButton'

const REASON = 'Your data is read-only'

function render(): string {
  return renderToStaticMarkup(
    createElement(ApplyRulesButton, { isApplying: false, isHeldOff: false, onApply: () => {} }),
  )
}

describe('the Reapply updated rules button while the user may only read', () => {
  it('is held back, still focusable, and described by the reason', () => {
    person.reason = REASON
    const markup = render()
    const button = /<button\b[^>]*>/.exec(markup)?.[0] ?? ''

    expect(button).toContain('aria-disabled="true"')
    expect(button).not.toMatch(/\sdisabled=""/)
    expect(button).toContain('aria-describedby=')
    expect(markup).toContain(REASON)
  })

  it('is wired to no press, so it cannot start the rules', () => {
    person.reason = REASON
    const onApply = vi.fn()
    const button = ApplyRulesButton({ isApplying: false, isHeldOff: false, onApply })

    expect(button.props.onClick).toBeUndefined()
    expect(onApply).not.toHaveBeenCalled()
  })

  it('is live for a user who may change data', () => {
    person.reason = null
    const markup = render()

    expect(markup).toContain('aria-disabled="false"')
    expect(markup).not.toContain(REASON)
  })
})
