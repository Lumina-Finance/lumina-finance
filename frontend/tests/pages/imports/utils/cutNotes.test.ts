/**
 * Guards the rule that an import keeps a row whose notes run over the limit and cuts them, counting
 * characters the way the API does, so a long memo never leaves a transaction out of an account
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { TRANSACTION_NOTES_MAX_LENGTH } from '@/api/transactions'
import { cutNotes, getNoteLength } from '@/pages/imports/utils/cutNotes'

describe('cutNotes', () => {
  it('leaves notes at the limit whole', () => {
    const notes = 'n'.repeat(TRANSACTION_NOTES_MAX_LENGTH)

    expect(cutNotes(notes)).toEqual({ notes, isCut: false })
  })

  it('cuts notes one character over the limit to their first characters', () => {
    const notes = `${'a'.repeat(TRANSACTION_NOTES_MAX_LENGTH)}b`

    expect(cutNotes(notes)).toEqual({ notes: 'a'.repeat(TRANSACTION_NOTES_MAX_LENGTH), isCut: true })
  })

  it('counts an emoji as one character and never splits it', () => {
    const notes = '😀'.repeat(TRANSACTION_NOTES_MAX_LENGTH + 1)

    const result = cutNotes(notes)

    expect(result.isCut).toBe(true)
    expect(result.notes).toBe('😀'.repeat(TRANSACTION_NOTES_MAX_LENGTH))
  })

  // The journal import refuses notes that end in whitespace, so a cut landing on a space or a line break
  // must not leave one behind
  it('leaves no whitespace at the end of a cut', () => {
    const afterWord = `${'a'.repeat(TRANSACTION_NOTES_MAX_LENGTH - 1)} tail`
    const afterLine = `${'a'.repeat(TRANSACTION_NOTES_MAX_LENGTH - 1)}\ntail`

    expect(cutNotes(afterWord)).toEqual({ notes: 'a'.repeat(TRANSACTION_NOTES_MAX_LENGTH - 1), isCut: true })
    expect(cutNotes(afterLine)).toEqual({ notes: 'a'.repeat(TRANSACTION_NOTES_MAX_LENGTH - 1), isCut: true })
    expect(cutNotes('b\n\n', 'd'.repeat(TRANSACTION_NOTES_MAX_LENGTH - 3))).toEqual({ notes: 'b', isCut: true })
  })

  it('passes missing notes through', () => {
    expect(cutNotes(null)).toEqual({ notes: null, isCut: false })
  })

  // An export's description is written ahead of the notes on its own line, in the one stored note
  it('leaves the notes the room a lead and its line break take', () => {
    const lead = 'd'.repeat(100)

    expect(cutNotes('n'.repeat(399), lead)).toEqual({ notes: 'n'.repeat(399), isCut: false })
    expect(cutNotes('n'.repeat(400), lead)).toEqual({ notes: 'n'.repeat(399), isCut: true })
  })

  it('counts the characters a note holds before the cut, a lead and its line break included', () => {
    expect(getNoteLength(null)).toBe(0)
    expect(getNoteLength('n'.repeat(620))).toBe(620)
    expect(getNoteLength('😀'.repeat(3))).toBe(3)
    expect(getNoteLength('n'.repeat(400), 'd'.repeat(100))).toBe(501)
    expect(getNoteLength(null, 'd'.repeat(100))).toBe(100)
  })

  it('drops the notes when the lead leaves no room for them, and says so when the lead alone is over', () => {
    expect(cutNotes('notes', 'd'.repeat(499))).toEqual({ notes: null, isCut: true })
    expect(cutNotes(null, 'd'.repeat(TRANSACTION_NOTES_MAX_LENGTH))).toEqual({ notes: null, isCut: false })
    expect(cutNotes(null, 'd'.repeat(TRANSACTION_NOTES_MAX_LENGTH + 1))).toEqual({ notes: null, isCut: true })
  })

  it('always returns notes that fit, cut only when the notes did not, and keeps the start', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: TRANSACTION_NOTES_MAX_LENGTH * 2 }), (notes) => {
        const result = cutNotes(notes)

        expect([...(result.notes ?? '')].length).toBeLessThanOrEqual(TRANSACTION_NOTES_MAX_LENGTH)
        expect(result.isCut).toBe([...notes].length > TRANSACTION_NOTES_MAX_LENGTH)
        expect(notes.startsWith(result.notes ?? '')).toBe(true)
      }),
    )
  })
})
