/**
 * Tests which words of a changed sentence count as new, so only those fade in when a notice changes and a
 * word that stays never fades because a copy of it was added earlier
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { findNewWords, splitWords } from '@/utils/words'

function listNewWords(before: string, after: string): string[] {
  const words = splitWords(after)
  return findNewWords(splitWords(before), words).flatMap((isNew, index) => (isNew ? [words[index].trim()] : []))
}

const sentences = fc
  .array(fc.constantFrom('from', 'the', 'date', 'Everyday', 'Dec\u00a012,'))
  .map((words) => words.join(' '))

describe('splitWords', () => {
  it('keeps every character of any text holding a word', () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        fc.pre(text.trim() !== '')
        expect(splitWords(text).join('')).toBe(text)
      }),
    )
  })
})

describe('findNewWords', () => {
  it('finds only the day and its comma when only the day changes', () => {
    expect(
      listNewWords(
        'Travel will start on Dec\u00a012,\u00a02026 and',
        'Travel will start on Dec\u00a021,\u00a02026 and',
      ),
    ).toEqual(['21', ','])
  })

  it('keeps a later word when a copy of it is added before it', () => {
    const before = 'Everyday already has transactions. Every other linked account will import from the date above.'
    const after = 'Everyday and Travel carry on from there. Every other linked account will import from the date above.'
    expect(listNewWords(before, after)).toEqual(['and', 'Travel', 'carry', 'on', 'from', 'there', '.'])
  })

  it('keeps a word when only the comma after it goes', () => {
    expect(listNewWords('Travel already has transactions, so', 'Travel already has transactions so')).toEqual([])
  })

  it('counts a comma as new when it follows another word than before', () => {
    expect(listNewWords('has transactions, so', 'has transactions up to 2026, so')).toEqual(['up', 'to', '2026', ','])
    expect(listNewWords('has transactions up to 2026, so', 'has transactions, so')).toEqual([','])
  })

  it('finds no new word in a sentence that only loses words', () => {
    expect(listNewWords('Everyday and Travel start today', 'Everyday start today')).toEqual([])
  })

  it('always keeps words the sentence before held in the same order', () => {
    fc.assert(
      fc.property(sentences, sentences, (before, after) => {
        const words = splitWords(after)
        const isNew = findNewWords(splitWords(before), words)
        const old = splitWords(before).map((word) => word.trim())
        let place = 0
        for (const kept of words.filter((_, index) => !isNew[index])) {
          place = old.indexOf(kept.trim(), place) + 1
          expect(place).toBeGreaterThan(0)
        }
        expect(findNewWords(words, words)).not.toContain(true)
      }),
    )
  })
})
