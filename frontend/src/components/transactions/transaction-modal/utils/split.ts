import { MAX_SPLIT_PARTS, MIN_SPLIT_PARTS, type Transaction, type TransactionPartPayload } from '@/api/transactions'
import {
  amountInputToMinorUnits,
  amountToInputString,
  applyTransactionDirection,
} from '@/components/transactions/transaction-modal/utils/money'
import type { TransactionFormValues, TransactionPartForm } from '@/components/transactions/transaction-modal/types'

// Why the Split button is greyed out on a transfer and on a transaction a refund link holds. The server
// refuses each with the same words
export const SPLIT_TRANSFER_REASON = "Transfers can't be split"
export const SPLIT_REFUNDED_REASON = "Please unlink this expense's refunds before splitting it"
export const SPLIT_REFUND_REASON = 'Please unlink this refund before splitting it'
export const SPLIT_GROUP_ACCOUNT_REASON = 'Only transactions in your own accounts can be split'

// Why the Split button is greyed out while the window holds a link Save hasn't made. A split folds the refunds
// away, and the server refuses a link to a split transaction
export const SPLIT_UNSAVED_LINK_REASON = 'Please save or remove the unsaved links before splitting this transaction'

// Why the Split button is greyed out in the window adding a refund to an expense, where nothing can be unlinked
export const SPLIT_NEW_REFUND_REASON = "A refund linked to an expense can't be split"

// Why the Split button is greyed out once the form holds parts. Remove split in the Parts box undoes it
export const SPLIT_ALREADY_SPLIT_REASON = 'This transaction is already split'

// Why a part's amount, date and account can't be changed in its own window
// The last three words don't break apart, so a narrow window never leaves "account" alone on a line
export const PART_LOCKED_REASON = "Your split transaction sets this part's amount, date and account"

// Why a part's Delete is greyed out. The server refuses a part's delete with the same advice
export const PART_DELETE_REASON = "Please remove this part in its split transaction's window"

let nextPartKey = 0

/** A key no other part row in this window holds, so React keeps each row's own state as rows come and go */
function newPartKey(): string {
  nextPartKey += 1
  return `part-${nextPartKey}`
}

/**
 * Builds the parts box of a transaction's form from its saved parts, or null when it isn't split
 *
 * @param exponent - The decimal places of the transaction's currency, or null when unknown. Each part's
 * amount is then left blank rather than scaled by a guess
 */
export function buildPartForms(transaction: Transaction, exponent: number | null): TransactionPartForm[] | null {
  if (!transaction.is_split || !transaction.parts?.length) return null
  return transaction.parts.map((part) => ({
    key: newPartKey(),
    id: part.id,
    category_id: part.category_id,
    merchant_id: part.merchant_id ?? '',
    amount: exponent === null ? '' : amountToInputString(part.amount, exponent),
    notes: part.notes ?? '',
    tag_ids: part.tags?.map((tag) => tag.id) ?? part.tag_ids,
  }))
}

/**
 * Starts splitting the form: the first part takes the transaction's category, merchant, tags and
 * whole amount, and the second starts empty, so what is left to split shows as the first is lowered
 */
export function startSplit(form: TransactionFormValues): TransactionPartForm[] {
  return [
    {
      key: newPartKey(),
      category_id: form.category_id,
      merchant_id: form.merchant_id,
      amount: form.amount,
      notes: '',
      tag_ids: form.tag_ids,
    },
    newPart(form),
  ]
}

/** An empty part paid to the transaction's merchant */
export function newPart(form: TransactionFormValues): TransactionPartForm {
  return { key: newPartKey(), category_id: '', merchant_id: form.merchant_id, amount: '', notes: '', tag_ids: [] }
}

/** Whether one more part can be added */
export function canAddPart(parts: TransactionPartForm[]): boolean {
  return parts.length < MAX_SPLIT_PARTS
}

/** Whether a part can be taken away and still leave the fewest parts a split holds */
export function canRemovePart(parts: TransactionPartForm[]): boolean {
  return parts.length > MIN_SPLIT_PARTS
}

/**
 * Leaves the split: the transaction takes the first part's category, merchant and tags, the values its
 * row showed while split
 */
export function removeSplit(form: TransactionFormValues): TransactionFormValues {
  const first = form.parts?.[0]
  if (!first) return { ...form, parts: null }
  return {
    ...form,
    parts: null,
    category_id: first.category_id || form.category_id,
    merchant_id: first.merchant_id || form.merchant_id,
    tag_ids: first.tag_ids,
  }
}

/**
 * Returns how much of the transaction's amount the parts leave unsplit, in minor units: more than
 * zero when some is left, less than zero when the parts go over. A blank part counts as zero
 *
 * @returns The amount left, or null when the transaction's own amount can't be read yet
 */
export function getSplitRemainder(form: TransactionFormValues, exponent: number | null): number | null {
  if (!form.parts || exponent === null) return null
  const total = amountInputToMinorUnits(form.amount, exponent)
  if (total === null) return null
  const parts = form.parts.reduce((sum, part) => sum + (amountInputToMinorUnits(part.amount, exponent) ?? 0), 0)
  return total - parts
}

/**
 * Returns what keeps the parts from saving, in the order the user meets them, or undefined when
 * they can be saved
 *
 * @param formatAmount - Writes a minor-unit amount in the transaction's currency
 */
export function getPartsError(
  form: TransactionFormValues,
  exponent: number | null,
  formatAmount: (minorUnits: number) => string,
): string | undefined {
  const parts = form.parts
  if (!parts) return undefined
  if (parts.length < MIN_SPLIT_PARTS) return `Add at least ${MIN_SPLIT_PARTS} parts`
  if (parts.some((part) => !part.category_id)) return 'Select a category for each part'
  if (exponent === null) return undefined
  if (parts.some((part) => amountInputToMinorUnits(part.amount, exponent) === null)) {
    return 'Each part must be more than zero'
  }
  const remainder = getSplitRemainder(form, exponent)
  if (remainder === null || remainder === 0) return undefined
  return remainder > 0
    ? `Please split the ${formatAmount(remainder)} left across the parts`
    : `Please take ${formatAmount(-remainder)} off the parts`
}

/**
 * Builds the parts a save sends, each signed the way the transaction goes. A part saved before keeps
 * its id, so the server keeps its links and tags
 */
export function buildPartsPayload(form: TransactionFormValues, exponent: number): TransactionPartPayload[] {
  return (form.parts ?? []).map((part) => ({
    ...(part.id && { id: part.id }),
    category_id: part.category_id,
    merchant_id: part.merchant_id || form.merchant_id,
    amount: applyTransactionDirection(amountInputToMinorUnits(part.amount, exponent) ?? 0, form.direction),
    notes: part.notes.trim() || null,
    tag_ids: part.tag_ids,
  }))
}

/**
 * Whether the parts differ from the saved ones, so an edit sends them only when something changed
 */
export function arePartsChanged(form: TransactionFormValues, transaction: Transaction, exponent: number): boolean {
  const saved = transaction.parts ?? []
  const sent = buildPartsPayload(form, exponent)
  if (sent.length !== saved.length) return true
  return sent.some((part, index) => {
    const before = saved[index]
    return (
      part.id !== before.id ||
      part.category_id !== before.category_id ||
      part.merchant_id !== (before.merchant_id ?? '') ||
      part.amount !== before.amount ||
      (part.notes ?? null) !== (before.notes ?? null) ||
      [...(part.tag_ids ?? [])].sort().join() !== [...before.tag_ids].sort().join()
    )
  })
}

/**
 * Why the Split button is greyed out for this form, or undefined when the transaction can be split
 *
 * @param transaction - The transaction being edited, absent for a new one
 * @param isGroupAccount - Whether the chosen account belongs to a group
 * @param hasUnsavedLinks - Whether the window holds a refund link or a new refund that Save hasn't made yet
 */
export function getSplitBlockedReason(
  form: TransactionFormValues,
  transaction: Transaction | undefined,
  isGroupAccount: boolean,
  refunding = false,
  hasUnsavedLinks = false,
): string | undefined {
  if (form.parts) return SPLIT_ALREADY_SPLIT_REASON
  if (form.kind === 'transfer') return SPLIT_TRANSFER_REASON
  if (refunding) return SPLIT_NEW_REFUND_REASON
  if (isGroupAccount) return SPLIT_GROUP_ACCOUNT_REASON
  if (transaction?.refund_transaction_ids?.length) return SPLIT_REFUNDED_REASON
  if (transaction?.refund_of_transaction_id) return SPLIT_REFUND_REASON
  if (hasUnsavedLinks) return SPLIT_UNSAVED_LINK_REASON
  return undefined
}
