/**
 * Guards the institution the accounts list names for each account. A linked account with no
 * institution of its own read "No institution" in the list while its own page named its bank, so the
 * list now names the linked bank, kept apart from any institution a person chose
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { getShownInstitutions } from '@/pages/accounts/utils/shownInstitutions'
import { createAccount, createInstitution } from './fixtures'

const harbour = createInstitution('harbour', 'Harbour Bank')
const northern = createInstitution('northern', 'Northern Credit Union')

describe('the institution the accounts list names', () => {
  it('keeps a chosen institution over the bank the account is linked to', () => {
    const visa = createAccount({ id: 'visa', institution: northern })

    expect(getShownInstitutions([visa], new Map([['visa', 'Harbour Bank']])).get('visa')).toEqual({
      key: 'northern',
      name: 'Northern Credit Union',
      institution: northern,
    })
  })

  it('names nothing for an account with no institution and no link, or a link with a blank bank name', () => {
    const rows = [createAccount({ id: 'cash' }), createAccount({ id: 'blank' })]

    const shown = getShownInstitutions(rows, new Map([['blank', '   ']]))

    expect(shown.has('cash')).toBe(false)
    expect(shown.has('blank')).toBe(false)
  })

  it('names a bank no account chose by its link, trimmed, with no logo', () => {
    const rows = [createAccount({ id: 'travel' })]

    expect(getShownInstitutions(rows, new Map([['travel', '  Coastal Savings ']])).get('travel')).toEqual({
      key: 'linked-bank:coastal savings',
      name: 'Coastal Savings',
      institution: null,
    })
  })

  it('keeps a linked bank apart from a chosen institution of the same name, with no logo', () => {
    // A bank's card and its chequing accounts can be separate institutions, so only a person's choice joins them
    const rows = [createAccount({ id: 'savings', institution: harbour }), createAccount({ id: 'everyday' })]

    expect(getShownInstitutions(rows, new Map([['everyday', 'Harbour Bank']])).get('everyday')).toEqual({
      key: 'linked-bank:harbour bank',
      name: 'Harbour Bank',
      institution: null,
    })
  })

  it('gives links to one bank the same key whatever their case and outer spacing', () => {
    const variant = fc
      .tuple(fc.constantFrom('', ' ', '  '), fc.boolean(), fc.constantFrom('', ' ', '\t'))
      .map(([before, upper, after]) => `${before}${upper ? 'COASTAL SAVINGS' : 'Coastal Savings'}${after}`)

    fc.assert(
      fc.property(variant, variant, (first, second) => {
        const rows = [createAccount({ id: 'a' }), createAccount({ id: 'b' })]
        const shown = getShownInstitutions(
          rows,
          new Map([
            ['a', first],
            ['b', second],
          ]),
        )
        expect(shown.get('a')?.key).toBe(shown.get('b')?.key)
      }),
    )
  })
})
