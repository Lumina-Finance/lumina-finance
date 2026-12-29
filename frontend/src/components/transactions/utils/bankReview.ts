import type { AccountsOverview } from '@/api/accounts'
import {
  REVIEW_PAUSE_COUNT,
  REVIEW_RESUME_COUNT,
  type BankReviewBacklog,
  type BankReviewItem,
  type BankReviewItemKind,
  type BankReviewRules,
  type CorrectableBankField,
} from '@/api/bank-sync'
import { isOwnPersonalAccount } from '@/utils/bankSync'
import { DATE_FORMATS, formatDate, parseYmd } from '@/utils/date'
import { formatExactMovedAmount } from '@/utils/formatCurrency'

// What a bank value the provider didn't send shows as, on the filing card and in the comparison. A
// dash, since a hyphen reads as a stray mark
export const MISSING_BANK_VALUE = '—'

// Why Accept waits on a correction changing a split transaction's amount. Its parts must add up to the
// new amount, and only the transaction's own window shares the amount across them
export const SPLIT_AMOUNT_REASON =
  "This transaction is split. Please open it, restore the bank's amount and make its parts add up to it"

/** Why Accept waits on a correction because its transaction is split, or undefined when it doesn't */
export function getSplitAmountReason(item: BankReviewItem): string | undefined {
  const amountChanged = item.current !== null && item.current.amount !== item.bank.amount
  return item.is_split && item.changed_fields.includes('amount') && amountChanged ? SPLIT_AMOUNT_REASON : undefined
}

export const REVIEW_KIND_LABELS: Record<BankReviewItemKind, string> = {
  new: 'New',
  correction: 'Correction',
  removal: 'Removal',
}

// What "The bank changed the …" calls each field, in the order the line names them
const CHANGED_FIELD_NAMES: [CorrectableBankField, string][] = [
  ['amount', 'amount'],
  ['date', 'date'],
  ['description', 'bank description'],
]

// The text an amount exactly as the bank sent it can take, as the server checks it
const RAW_AMOUNT_PATTERN = /^([+-]?)(\d+)(?:\.(\d+))?$/

/** One account's bank items, or the backlog notice's account, named as the accounts list names it */
type ReviewAccount = Pick<AccountsOverview, 'id' | 'name'>

/**
 * How a review row shows its amount: signed text, its direction for the colour, and whether it is
 * struck through as an amount a removal would take out of the ledger
 */
type ReviewItemAmount = {
  text: string
  sign: -1 | 0 | 1
  isStruckThrough: boolean
}

/**
 * The notice above the items when an account in scope is paused or close to pausing for its backlog
 */
export type BacklogNotice = {
  tone: 'paused' | 'warning'
  text: string
}

/**
 * Joins names into a list read as one phrase, as in "amount, date and bank description"
 */
function joinWithAnd(names: string[]): string {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** What a waiting row shows where a ledger row shows its category and its merchant */
export type ReviewRowText = {
  /** The category's place: the category a new item takes, or what a correction or removal is about */
  heading: string

  /** The merchant's place: the merchant a new item takes, or else the bank's description */
  name: string

  /** The category whose icon the row shows, or null for the row's stand-in icon */
  categoryId: string | null
}

/**
 * Says what a waiting row shows, the way a ledger row shows a transaction. A new item shows the
 * category and the merchant the user's import rules gave it, or "Uncategorized" and the bank's
 * description where they gave none. A correction or removal says what the bank changed in the
 * category's place, since the row stands for a change to a transaction already in the ledger
 */
export function describeReviewRow(item: BankReviewItem): ReviewRowText {
  if (item.kind === 'new') {
    return {
      heading: item.rule_fill?.category?.name ?? 'Uncategorized',
      name: item.rule_fill?.merchant?.name ?? item.bank.description,
      categoryId: item.rule_fill?.category?.id ?? null,
    }
  }
  if (item.kind === 'removal') {
    return { heading: 'The bank no longer reports this transaction', name: item.bank.description, categoryId: null }
  }
  const changed = CHANGED_FIELD_NAMES.filter(([field]) => item.changed_fields.includes(field)).map(([, name]) => name)
  return {
    heading: changed.length > 0 ? `The bank changed the ${joinWithAnd(changed)}` : 'The bank changed this transaction',
    name: item.bank.description,
    categoryId: null,
  }
}

/** Why Approve all is unavailable while no waiting item holds a merchant and a category it can take */
export const APPROVE_ALL_NONE_ADDABLE_REASON = 'No waiting item is ready to add: each needs a merchant and a category'

/**
 * Why Approve all is unavailable, or null while it can add an item. The fact comes from the first
 * page of the list and covers every waiting new item, never only the rows loaded. When the only items
 * ready sit in read-only accounts, the server's sentence for those accounts says why
 */
export function getApproveAllReason(rules: Pick<BankReviewRules, 'any_addable' | 'read_only_reason'>): string | null {
  if (rules.any_addable) return null
  return rules.read_only_reason ?? APPROVE_ALL_NONE_ADDABLE_REASON
}

/** Whether an item holds the merchant and the category it needs to be added as it is */
function isFilled(item: BankReviewItem): boolean {
  return Boolean(item.rule_fill?.merchant && item.rule_fill.category)
}

/** A waiting new item the user ticked, at the version it had when it was ticked */
export type TickedReviewItem = BankReviewItem & {
  /** Set once the item changed after it was ticked, so its values are no longer the ones the user chose */
  hasChanged: boolean

  /** Set while its account is archived. An archived account takes no new transactions */
  isArchived: boolean
}

/**
 * The ticked items that look ready to add. The server checks more than an item shows, such as a file's
 * row the ledger already holds, so a press may still leave one of these waiting
 */
export function getReadyTickedItems(items: TickedReviewItem[]): TickedReviewItem[] {
  return items.filter(
    (item) =>
      isFilled(item) &&
      item.bank.amount !== null &&
      !item.rule_fill?.tags_left_out &&
      !item.hasChanged &&
      !item.isArchived,
  )
}

/**
 * Why Approve selected is unavailable, or null while a ticked item looks ready to add
 *
 * @param items - The ticked items, at least one
 */
export function getApproveSelectedReason(items: TickedReviewItem[]): string | null {
  if (getReadyTickedItems(items).length > 0) return null
  // Ticking a changed item again makes it ready only when nothing else holds it back
  const changedCount = getReadyTickedItems(items.map((item) => ({ ...item, hasChanged: false }))).length
  if (changedCount === 1) {
    return '1 ticked item changed after you ticked it. Please untick it, then tick it again to add it'
  }
  if (changedCount > 1) {
    return `${changedCount} ticked items changed after you ticked them. Please untick them, then tick them again to add them`
  }
  if (items.every((item) => item.isArchived)) return 'Nothing you ticked can be added while its account is archived'
  if (!items.some(isFilled)) return 'No ticked item is ready to add: each needs a merchant and a category'
  return "No ticked item is ready to add. Please open each item to see what's wrong"
}

/**
 * Formats an amount exactly as the bank sent it, with every decimal place it carried, signed as any
 * amount that moved is. Text the server would never send is shown as it came
 */
export function formatRawAmount(rawAmount: string, currency: string): Omit<ReviewItemAmount, 'isStruckThrough'> {
  const match = RAW_AMOUNT_PATTERN.exec(rawAmount)
  if (!match) return { text: rawAmount, sign: 0 }
  const [, sign, whole, fraction = ''] = match
  const amount = BigInt(`${whole}${fraction}`) * (sign === '-' ? -1n : 1n)
  return {
    text: formatExactMovedAmount(amount, currency, fraction.length),
    sign: amount < 0n ? -1 : amount > 0n ? 1 : 0,
  }
}

/**
 * Formats an amount the bank sent, or exactly as the bank sent it when its currency can't hold it,
 * never rounded
 *
 * @param formatMovedCurrency - The app's formatter for an amount that moved, bound to the currency list
 */
export function formatBankAmount(
  values: { amount: number | null; raw_amount: string | null },
  currency: string,
  formatMovedCurrency: (minorUnits: number, currency: string) => string,
): string {
  return values.amount === null
    ? formatRawAmount(values.raw_amount ?? '', currency).text
    : formatMovedCurrency(values.amount, currency)
}

/**
 * Returns the amount a review row shows, in the account's currency
 *
 * A removal shows the ledger amount it would take out, struck through, since the bank's last value
 * can differ from the one the user approved. Every other item shows the bank's amount, or the amount
 * exactly as the bank sent it when its currency can't hold it
 *
 * @param formatMovedCurrency - The app's formatter for an amount that moved, bound to the currency list
 */
export function getReviewItemAmount(
  item: BankReviewItem,
  currency: string,
  formatMovedCurrency: (minorUnits: number, currency: string) => string,
): ReviewItemAmount {
  const isStruckThrough = item.kind === 'removal'
  const amount = isStruckThrough && item.current ? item.current.amount : item.bank.amount
  if (amount === null) {
    return { ...formatRawAmount(item.bank.raw_amount ?? '', currency), isStruckThrough }
  }
  return { text: formatMovedCurrency(amount, currency), sign: amount < 0 ? -1 : amount > 0 ? 1 : 0, isStruckThrough }
}

/**
 * Formats the bank's date of an item, adding the year only for a date outside today's year
 *
 * @param today - Today as "YYYY-MM-DD" in the user's profile timezone
 */
export function formatReviewDate(ymd: string, today: string): string {
  const date = parseYmd(ymd)
  if (!date) return ymd
  return formatDate(date, ymd.slice(0, 4) === today.slice(0, 4) ? DATE_FORMATS.monthDay : DATE_FORMATS.monthDayYear)
}

/**
 * Words the backlog notice for the accounts in scope, naming them in the order they are given
 *
 * A paused account takes precedence, since its sync has stopped, and a warning shows only when none
 * is paused. Several accounts are listed together, separated by commas
 *
 * @param accounts - The accounts in scope, in the order to name them
 */
export function describeBacklogNotice(backlogs: BankReviewBacklog[], accounts: ReviewAccount[]): BacklogNotice | null {
  const backlogByAccount = new Map(backlogs.map((backlog) => [backlog.account_id, backlog]))
  const named = accounts.flatMap((account) => {
    const backlog = backlogByAccount.get(account.id)
    return backlog ? [{ name: account.name, backlog }] : []
  })
  const list = (entries: typeof named) =>
    entries
      .map(({ name, backlog }) => `${backlog.waiting_new_count.toLocaleString()} new to review in ${name}`)
      .join(', ')

  const paused = named.filter(({ backlog }) => backlog.paused)
  if (paused.length > 0) {
    return { tone: 'paused', text: `Paused · ${list(paused)}. Sync resumes at ${REVIEW_RESUME_COUNT} or fewer.` }
  }
  const warned = named.filter(({ backlog }) => backlog.review_warning)
  if (warned.length > 0) {
    return { tone: 'warning', text: `${list(warned)}. Sync pauses at ${REVIEW_PAUSE_COUNT}.` }
  }
  return null
}

/**
 * Returns the accounts whose bank items the review block and the pending strip show for a transaction list
 *
 * Only a user who can link or has linked has bank items, so anyone else reads none at all. Unlinking an
 * account or disconnecting its connection keeps its waiting items, so an account needn't be linked
 * still. A list of every account reads every account's items. The server keeps those to the user's own
 * personal accounts. A list scoped to some accounts reads only those of them that are the user's own
 * personal accounts, since the server refuses the rest, and none at all when it holds none of them
 *
 * @param listAccountIds - The accounts the list is filtered or fixed to, empty or absent for every account
 * @param readsItems - Whether the deployment lets the user link, or the user has a live link
 * @returns The accounts to read, or undefined for every account
 */
export function getReviewAccountIds(
  accounts: Pick<AccountsOverview, 'id' | 'owner_id' | 'group_id'>[],
  userId: string,
  listAccountIds: string[] | undefined,
  readsItems: boolean,
): string[] | undefined {
  if (!readsItems) return []
  if (!listAccountIds || listAccountIds.length === 0) return undefined
  const ownPersonal = new Set(
    accounts.filter((account) => isOwnPersonalAccount(account, userId)).map((account) => account.id),
  )
  return listAccountIds.filter((accountId) => ownPersonal.has(accountId))
}

/**
 * Picks the new item to review after the given one: the next new item in the block's order, or once
 * none follows, the first new item before it. Null when no other new item is loaded
 *
 * @param items - The loaded items in the block's order
 */
export function findNextNewItem(items: BankReviewItem[], itemId: string): BankReviewItem | null {
  const index = items.findIndex((item) => item.id === itemId)
  const following = items.slice(index + 1)
  const preceding = index === -1 ? [] : items.slice(0, index)
  return [...following, ...preceding].find((item) => item.kind === 'new') ?? null
}
