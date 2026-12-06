import type { AccountsOverview } from '@/api/accounts'
import type { Institution } from '@/api/institutions'

/**
 * The institution the accounts list names for an account. The key groups and filters accounts at the
 * same institution together, and the institution is the chosen one, with its logo, when there is one
 */
export type ShownInstitution = {
  key: string
  name: string
  institution: Institution | null
}

// Keys a bank named only by a link, kept apart from chosen institutions' ids and the no-institution group
const LINKED_BANK_KEY_PREFIX = 'linked-bank:'

/**
 * Works out the institution the accounts list names for each account: the institution chosen for it,
 * otherwise the bank it is linked to, as the account's own page names it. A linked bank never joins a
 * chosen institution, even one with the same name, since a bank's card and its chequing accounts can be
 * separate institutions. A person who wants them together chooses that institution for the linked
 * account. Links to one bank share a group, compared ignoring case and spacing at either end. An
 * account with neither is left out
 *
 * @param rows - The accounts listed
 * @param bankNames - The name of the bank each linked account follows, by account id
 */
export function getShownInstitutions(
  rows: AccountsOverview[],
  bankNames: ReadonlyMap<string, string>,
): Map<string, ShownInstitution> {
  const shown = new Map<string, ShownInstitution>()
  for (const account of rows) {
    if (account.institution) {
      shown.set(account.id, {
        key: account.institution.id,
        name: account.institution.name,
        institution: account.institution,
      })
      continue
    }
    const bankName = bankNames.get(account.id)?.trim()
    if (!bankName) continue
    shown.set(account.id, {
      key: `${LINKED_BANK_KEY_PREFIX}${bankName.toLocaleLowerCase()}`,
      name: bankName,
      institution: null,
    })
  }
  return shown
}
