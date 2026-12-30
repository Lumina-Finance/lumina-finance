import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import RevealRow from '@/components/transactions/transaction-modal/sections/RevealRow'

const motion = vi.hoisted(() => ({ props: null as Record<string, unknown> | null, reduced: false }))

vi.mock('motion/react', () => ({
  useIsPresent: () => true,
  useReducedMotion: () => motion.reduced,
  motion: {
    div: ({ children, ...props }: { children: ReactNode }) => {
      motion.props = props
      return createElement('div', null, children)
    },
  },
}))

describe('a row joining or leaving a list of links', () => {
  // A split's Category and Tags fold away in one, so an open dropdown list inside must draw past the row at rest
  it('clips only while it moves', () => {
    motion.reduced = false
    renderToStaticMarkup(<RevealRow>row</RevealRow>)

    expect(motion.props).toMatchObject({
      initial: { overflow: 'hidden' },
      animate: { transitionEnd: { overflow: 'visible' } },
      exit: { overflow: 'hidden' },
    })
  })

  it('does not animate for a user who asks for reduced motion', () => {
    motion.reduced = true
    renderToStaticMarkup(<RevealRow>row</RevealRow>)

    expect(motion.props).toMatchObject({ transition: { duration: 0 } })
  })
})
