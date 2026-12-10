/**
 * Tests the width keyframes a button eases over when its content changes, so a rewrite catches a width that
 * animates under reduced motion or when it did not change. Also the bounds of the fade shares for the words
 * giving way to each other, so the old word is always gone before the new one begins and no share leaves the
 * ease
 */
import { describe, expect, it } from 'vitest'
import { getFadeFitShares, getWidthEaseKeyframes, getWordSwapShares, WORD_SWAP_SPLIT } from '@/utils/widthEase'

describe('width ease keyframes', () => {
  it('eases a changed width, which an auto width can be eased from', () => {
    expect(getWidthEaseKeyframes(118.5, 40, false)).not.toBeNull()
    expect(getWidthEaseKeyframes(40, 118.5, false)).not.toBeNull()
  })

  it('animates nothing under reduced motion, so the width changes at once', () => {
    expect(getWidthEaseKeyframes(118.5, 40, true)).toBeNull()
  })

  it('animates nothing when the width did not change', () => {
    expect(getWidthEaseKeyframes(40, 40.2, false)).toBeNull()
  })
})

describe('fade fit shares', () => {
  it('never lets a fade start past the end of the ease or before its start', () => {
    expect(getFadeFitShares(100, 110, 300, 0).incomingStart).toBe(1)
    expect(getFadeFitShares(110, 100, 0, 300).outgoingEnd).toBe(0)
    expect(getFadeFitShares(100, 100, 50, 50)).toEqual({ incomingStart: 0, outgoingEnd: 1 })
  })
})

describe('word swap shares', () => {
  it('still separates the two words when the width does not change', () => {
    expect(getWordSwapShares(150, 150, 140, 140)).toEqual({
      incomingStart: WORD_SWAP_SPLIT,
      outgoingEnd: WORD_SWAP_SPLIT,
    })
  })

  it('separates the two for any pair of widths, whatever room each word needs', () => {
    for (const [from, to] of [
      [100, 250],
      [250, 100],
      [100, 100.4],
      [180, 120],
    ]) {
      for (const reach of [0, 90, 140, 400]) {
        const { incomingStart, outgoingEnd } = getWordSwapShares(from, to, reach, reach)
        expect(outgoingEnd, `${from} to ${to} with reach ${reach}`).toBeLessThanOrEqual(incomingStart)
      }
    }
  })
})
