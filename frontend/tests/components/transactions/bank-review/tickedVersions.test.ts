/**
 * Guards which version of a ticked item Approve selected sends. A sync or Reapply updated rules can change
 * an item after the user ticked it, and sending its new version would add values the user never chose
 */
import { describe, expect, it } from 'vitest'
import { keepTickedVersions } from '@/components/transactions/bank-review/useReviewSelection'
import { createReviewItem } from './fixtures'

const itemAt = (id: string, version: number) => createReviewItem(id, 'new', 'everyday', { version })

describe('the version a ticked item is sent at', () => {
  it('stays the one it was ticked at when the item changes, while a newly ticked item takes its current one', () => {
    const ticked = keepTickedVersions(new Map(), ['coffee'], [itemAt('coffee', 1)])
    const later = keepTickedVersions(ticked, ['coffee', 'lunch'], [itemAt('coffee', 2), itemAt('lunch', 4)])

    expect([...later]).toEqual([
      ['coffee', 1],
      ['lunch', 4],
    ])
  })

  it('is the current one once the item is unticked and ticked again', () => {
    const ticked = keepTickedVersions(new Map(), ['coffee'], [itemAt('coffee', 1)])
    const unticked = keepTickedVersions(ticked, [], [])
    const again = keepTickedVersions(unticked, ['coffee'], [itemAt('coffee', 2)])

    expect([...again]).toEqual([['coffee', 2]])
  })

  it('comes back as the same map while the ticks do not change, so a render sets no state', () => {
    const ticked = keepTickedVersions(new Map(), ['coffee'], [itemAt('coffee', 1)])

    expect(keepTickedVersions(ticked, ['coffee'], [itemAt('coffee', 2)])).toBe(ticked)
  })
})
