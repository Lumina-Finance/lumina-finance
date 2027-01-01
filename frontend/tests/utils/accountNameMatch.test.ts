/**
 * Covers matching a name from an import or a bank to one of the user's accounts
 *
 * These tests catch a name two accounts fit equally well settling on whichever came first, a weaker
 * likeness beating an exact name, a bank account's last digits read as a file extension, and a tie among weaker names outliving a better match
 */
import { describe, expect, it } from 'vitest'
import type { AccountsOverview } from '@/api/accounts'
import { findBestAccountNameMatch, matchAccountName } from '@/utils/accountNameMatch'

const named = (...names: string[]) => names.map((name) => ({ name }))

describe('matchAccountName', () => {
  it('reads no account from a name none resembles', () => {
    expect(matchAccountName('Holiday fund', named('Everyday Checking'))).toEqual({ kind: 'none' })
  })

  it('takes an exact name over a partial one, spelling chequing as checking', () => {
    expect(matchAccountName('Everyday Chequing', named('Everyday', 'Everyday Checking'))).toEqual({
      kind: 'one',
      account: { name: 'Everyday Checking' },
    })
  })

  it("keeps the digits a bank ends a name in, and drops only an imported file's extension", () => {
    const accounts = named('Chequing ...5678', 'Chequing ...1234') as AccountsOverview[]
    expect(matchAccountName('Chequing ...1234', accounts)).toMatchObject({ account: { name: 'Chequing ...1234' } })
    expect(findBestAccountNameMatch('Everyday.qif', named('Every', 'Everyday') as AccountsOverview[])).toEqual({
      name: 'Everyday',
    })
  })

  it('says several accounts tie rather than choosing one', () => {
    expect(matchAccountName('Savings', named('Savings', 'Savings'))).toEqual({ kind: 'tied' })
  })

  it('settles on a better match found after a tie', () => {
    expect(matchAccountName('Holiday savings', named('Holiday', 'Holiday', 'Holiday savings'))).toMatchObject({
      kind: 'one',
      account: { name: 'Holiday savings' },
    })
  })
})
