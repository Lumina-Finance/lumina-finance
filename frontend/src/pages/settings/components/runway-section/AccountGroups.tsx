import { useState } from 'react'
import { Wallet } from 'lucide-react'
import type { AccountsOverview } from '@/api/accounts'
import { CollapsibleSection } from '@/components/collapsible-section/Section'
import { InstitutionMark } from '@/components/display/InstitutionMark'
import { RunwayAccountTile } from './AccountTiles'

interface RunwayAccountGroupsProps {
  accounts: AccountsOverview[]
  selection: Set<string>
  onToggle: (id: string) => void
}

interface AccountGroup {
  key: string
  accounts: AccountsOverview[]
  institution: AccountsOverview['institution']
}

/** The group for accounts held at no institution, such as cash. Its row reads "Cash", as the tiles do */
const NO_INSTITUTION_KEY = 'no-institution'

/**
 * Groups the eligible runway accounts by the institution that holds them, one collapsible row per
 * institution with its logo and name, and how many of its accounts count toward runway beside them. The
 * groups start closed, so a long list of accounts reads as a short list of banks, and the count shows
 * which banks already have accounts chosen without opening them
 */
export function RunwayAccountGroups({ accounts, selection, onToggle }: RunwayAccountGroupsProps) {
  const groups = groupByInstitution(accounts)
  const [openKeys, setOpenKeys] = useState<Set<string>>(() => new Set())

  const toggleGroup = (key: string) => {
    setOpenKeys((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  return (
    <div className="settings-bank-list border-b" style={{ borderColor: 'var(--app-border)' }}>
      {groups.map((group) => {
        const chosen = group.accounts.filter((account) => selection.has(account.id)).length
        return (
          <CollapsibleSection
            key={group.key}
            mark={
              group.institution ? (
                <InstitutionMark institution={group.institution} size="row" />
              ) : (
                <span
                  className="flex h-5 w-5 items-center justify-center rounded-full"
                  style={{ border: '1px dashed var(--app-border-strong)', color: 'var(--app-text-muted)' }}
                  aria-hidden
                >
                  <Wallet size={12} />
                </span>
              )
            }
            label={group.institution?.name ?? 'Cash'}
            summary={
              <span className="text-sm" style={{ color: 'var(--app-text-subtle)' }}>
                {chosen} of {group.accounts.length} selected
              </span>
            }
            expanded={openKeys.has(group.key)}
            onToggle={() => toggleGroup(group.key)}
          >
            <div className="settings-account-list settings-choice-grid pb-3">
              {group.accounts.map((account) => (
                <RunwayAccountTile
                  key={account.id}
                  account={account}
                  selected={selection.has(account.id)}
                  onToggle={() => onToggle(account.id)}
                />
              ))}
            </div>
          </CollapsibleSection>
        )
      })}
    </div>
  )
}

/**
 * Sorts accounts into one group per institution, in the order each institution first appears, with
 * accounts held at no institution last
 */
function groupByInstitution(accounts: AccountsOverview[]): AccountGroup[] {
  const groups = new Map<string, AccountGroup>()
  for (const account of accounts) {
    const key = account.institution?.id ?? NO_INSTITUTION_KEY
    const group = groups.get(key) ?? { key, accounts: [], institution: account.institution }
    group.accounts.push(account)
    groups.set(key, group)
  }

  const ordered = [...groups.values()]
  return [
    ...ordered.filter((group) => group.key !== NO_INSTITUTION_KEY),
    ...ordered.filter((group) => group.key === NO_INSTITUTION_KEY),
  ]
}
