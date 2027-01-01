import type { AccountsOverview } from '@/api/accounts'

/** The accounts a name could mean: none, the one that fits best, or several fitting equally well */
type AccountNameMatch<A> = { kind: 'none' } | { kind: 'one'; account: A } | { kind: 'tied' }

/**
 * Reads which account a name from outside the app means, telling a name no account resembles from one
 * that several resemble equally
 *
 * @param source - The name as an import or a bank gave it
 */
export function matchAccountName<A extends Pick<AccountsOverview, 'name'>>(
  source: string,
  accounts: readonly A[],
): AccountNameMatch<A> {
  let bestMatch: { account: A; score: number } | null = null
  let tied = false

  for (const account of accounts) {
    const score = scoreAccountNameMatch(source, account.name)
    if (score <= 0) continue

    if (!bestMatch || score > bestMatch.score) {
      bestMatch = { account, score }
      tied = false
      continue
    }

    if (score === bestMatch.score) tied = true
  }

  if (!bestMatch) return { kind: 'none' }
  return tied ? { kind: 'tied' } : { kind: 'one', account: bestMatch.account }
}

/**
 * Returns the one account whose name best matches an import source, often a file's name, or null where
 * nothing scores or two accounts tie. Only here is a file extension dropped, since a bank ends an
 * account's name in its last digits, as in "Chequing ...1234"
 */
export function findBestAccountNameMatch(source: string, accounts: AccountsOverview[]) {
  const match = matchAccountName(source.replace(/\.[a-z0-9]+$/i, ''), accounts)
  return match.kind === 'one' ? match.account : null
}

function scoreAccountNameMatch(source: string, accountName: string) {
  const normalizedSource = normalizeAccountName(source)
  const normalizedAccount = normalizeAccountName(accountName)
  if (!normalizedSource || !normalizedAccount) return 0

  const compactSource = normalizedSource.replace(/\s/g, '')
  const compactAccount = normalizedAccount.replace(/\s/g, '')
  if (normalizedSource === normalizedAccount || compactSource === compactAccount) return 100

  const cleanSource = removeAccountNoise(normalizedSource)
  const cleanAccount = removeAccountNoise(normalizedAccount)
  if (!cleanSource || !cleanAccount) return 0

  const cleanCompactSource = cleanSource.replace(/\s/g, '')
  const cleanCompactAccount = cleanAccount.replace(/\s/g, '')
  if (cleanSource === cleanAccount || cleanCompactSource === cleanCompactAccount) return 95

  const shorterLength = Math.min(cleanSource.length, cleanAccount.length)
  if (shorterLength >= 4 && (cleanSource.includes(cleanAccount) || cleanAccount.includes(cleanSource))) return 85

  const sourceTokens = new Set(cleanSource.split(' '))
  const accountTokens = new Set(cleanAccount.split(' '))
  const sharedCount = [...sourceTokens].filter((token) => accountTokens.has(token)).length
  const smallerTokenCount = Math.min(sourceTokens.size, accountTokens.size)
  const largerTokenCount = Math.max(sourceTokens.size, accountTokens.size)

  if (smallerTokenCount >= 2 && sharedCount === smallerTokenCount) return 80
  if (sharedCount / smallerTokenCount >= 0.67 && sharedCount / largerTokenCount >= 0.5) return 70

  return 0
}

/**
 * Lowercases a name, drops its punctuation, and spells chequing as checking
 */
export function normalizeAccountName(value: string) {
  return value
    .toLowerCase()
    .replace(/\bchequing\b/g, 'checking')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function removeAccountNoise(value: string) {
  const noise = new Set(['account', 'acct', 'activity', 'csv', 'export', 'statement', 'transaction', 'transactions'])
  return value
    .split(' ')
    .filter((part) => part && !noise.has(part))
    .join(' ')
}
