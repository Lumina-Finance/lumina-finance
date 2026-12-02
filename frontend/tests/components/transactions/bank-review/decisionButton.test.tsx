/**
 * Covers the review modal's decision button when a decision takes two presses
 *
 * These tests catch the second label showing before the first press, and the button named by both
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ReviewDecisionButton } from '@/components/transactions/bank-review/DecisionButton'
import { withReadOnlyProfile } from '@tests/hooks/readOnlyFixtures'

// The crossfade needs a browser to mount, so the button's content is drawn without its animated layers
vi.mock('@/components/loading/Crossfade', () => ({ Crossfade: ({ children }: { children: unknown }) => children }))

function render(confirm?: { label: string; announcement: string }): string {
  return renderToStaticMarkup(
    withReadOnlyProfile(
      createElement(ReviewDecisionButton, {
        label: 'Dismiss',
        tone: 'danger',
        loading: false,
        disabled: false,
        onClick: () => {},
        confirm,
      }),
    ),
  )
}

describe('a two-press decision button', () => {
  const confirm = { label: 'Yes, dismiss', announcement: 'Press again.' }

  it('shows the first label alone to start, the second waiting for the first press', () => {
    const markup = render(confirm)

    expect(markup).toContain('>Dismiss</span>')
    expect(markup).not.toContain('Yes, dismiss')
  })

  it('names the button by the label shown, not by both', () => {
    expect(render(confirm)).toContain('aria-label="Dismiss"')
  })

  it('keeps a plain decision to its one label', () => {
    expect(render()).toMatch(/aria-label="Dismiss"[^>]*>(<[^>]*>)*Dismiss</)
  })
})
