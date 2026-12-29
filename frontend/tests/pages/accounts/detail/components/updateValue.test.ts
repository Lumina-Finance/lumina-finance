/**
 * Tests what the Update value field starts with and what stops Update, so a value typed with a minus, left
 * blank or left as it was is caught on the field before anything is sent
 */
import { describe, expect, it } from 'vitest'
import {
  getInitialValueText,
  getUpdateValueProblems,
} from '@/pages/accounts/detail/components/update-value/updateValue'

const HOUSE_VALUE = 65000000

describe('the text the field starts with', () => {
  it("is the current value in the currency's own decimals", () => {
    expect(getInitialValueText(HOUSE_VALUE, 2)).toBe('650000.00')
    expect(getInitialValueText(HOUSE_VALUE, 0)).toBe('65000000')
  })

  it('is empty for an account with no value yet, or one below zero', () => {
    expect(getInitialValueText(0, 2)).toBe('')
    expect(getInitialValueText(-1200, 2)).toBe('')
  })
})

describe('what stops Update', () => {
  it.each([
    ['680000', {}],
    ['0', {}],
    ['', { value: 'Please enter a value' }],
    ['650000.00', { value: 'Must differ from the current value' }],
    ['-5', { value: 'Must be zero or higher' }],
  ])('reads %j against a value of 650,000.00', (text, problems) => {
    expect(getUpdateValueProblems(false, text, HOUSE_VALUE, 2)).toEqual(problems)
  })

  it('is a minus the field refused, whatever the text left in it', () => {
    expect(getUpdateValueProblems(true, '680000', HOUSE_VALUE, 2)).toEqual({ value: 'Must be zero or higher' })
  })
})
