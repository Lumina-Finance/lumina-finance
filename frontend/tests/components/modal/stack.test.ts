/**
 * Tests what the modal stack tells the tooltips, so a tooltip showing under a resting pointer goes away
 * as a dialogue opens over it
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerOpenModal, subscribeToModalOpening, unregisterOpenModal } from '@/components/modal/stack'

describe('the modal stack', () => {
  beforeEach(() => {
    vi.stubGlobal('document', { getElementById: () => null })
  })

  afterEach(() => {
    unregisterOpenModal('first')
    unregisterOpenModal('second')
    vi.unstubAllGlobals()
  })

  it('tells a subscriber each time a dialogue opens, stacked ones included', () => {
    const opened = vi.fn()
    const unsubscribe = subscribeToModalOpening(opened)

    registerOpenModal('first')
    registerOpenModal('second')

    expect(opened).toHaveBeenCalledTimes(2)
    unsubscribe()
  })

  it('says nothing when a dialogue closes, so a tooltip opened inside the one below is left alone', () => {
    registerOpenModal('first')
    registerOpenModal('second')
    const opened = vi.fn()
    const unsubscribe = subscribeToModalOpening(opened)

    unregisterOpenModal('second')

    expect(opened).not.toHaveBeenCalled()
    unsubscribe()
  })

  it('stops telling a subscriber once it has unsubscribed', () => {
    const opened = vi.fn()
    subscribeToModalOpening(opened)()

    registerOpenModal('first')

    expect(opened).not.toHaveBeenCalled()
  })
})
