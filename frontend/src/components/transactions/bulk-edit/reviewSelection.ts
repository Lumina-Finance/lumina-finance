/**
 * The rules a selection follows once it can hold new items waiting for review beside ledger
 * transactions: what each bulk action says while it is off, what a bulk add sends and what the
 * toasts after a bulk add or dismissal say
 *
 * A new item has no merchant or category yet, so adding it in bulk needs both, and it keeps its own
 * bank amount. It isn't in the ledger, so it can be dismissed but not deleted or exported
 */
import type { ApproveAllResult, ApproveSelectedResult, BankReviewItem, BulkAddReviewValues } from '@/api/bank-sync'
import { MAX_BULK_EDIT_TRANSACTIONS } from '@/components/transactions/bulk-edit/constants'
import type { BulkEditFields } from '@/components/transactions/bulk-edit/selection'
import { countNoun } from '@/utils/bankSync'

/** What an empty selection says on a list that offers items waiting for review too */
export const NOTHING_TICKED_WITH_REVIEW = 'Please tick a transaction or review item first'

/**
 * Why a row can't be ticked once the selection holds as many as one bulk edit takes. A list that
 * offers items waiting for review names them too, since its transactions and items share the limit
 *
 * @param offersReview - Whether the list offers items waiting for review beside its transactions
 */
export function describeTickLimit(offersReview: boolean): string {
  const ticked = offersReview ? 'transactions and review items' : 'transactions'
  return `Up to ${MAX_BULK_EDIT_TRANSACTIONS} ${ticked} can be ticked at once`
}

/** Why Delete is off while an item waiting for review is ticked */
export const REVIEW_ITEMS_NOT_DELETED = 'Use Dismiss, not Delete, for items waiting for review'

/** Why Dismiss is off while a ledger transaction is ticked */
export const ONLY_REVIEW_ITEMS_DISMISSED = 'Dismiss works only on items waiting for review'

/** Why Edit is off while a ticked item waiting for review has a bank amount its currency can't hold */
export const REVIEW_ITEMS_NEED_THEIR_OWN_AMOUNT = 'Items missing an amount are added one at a time'

/** Why Export selected is off while only items waiting for review are ticked */
export const REVIEW_ITEMS_NOT_EXPORTED = "Items waiting for review aren't in your ledger yet"

/** Why the bulk edit can't be applied while items waiting for review are ticked and a merchant or category isn't chosen */
export const REVIEW_ITEMS_NEED_MERCHANT_AND_CATEGORY =
  'Please choose a merchant and a category to add items to your ledger'

/** What Merchant says on its label row once the edit is refused for want of one, as the transaction dialogue's does */
export const MERCHANT_NEEDED = 'Select a merchant'

/** What Category says on its label row once the edit is refused for want of one, as the transaction dialogue's does */
export const CATEGORY_NEEDED = 'Select a category'

/**
 * Says why Dismiss is off, or nothing while it can run
 *
 * @param ledgerCount - How many ledger transactions are ticked
 * @param reviewCount - How many items waiting for review are ticked
 */
export function getDismissBlockReason(ledgerCount: number, reviewCount: number): string | undefined {
  if (ledgerCount > 0) return ONLY_REVIEW_ITEMS_DISMISSED
  if (reviewCount === 0) return NOTHING_TICKED_WITH_REVIEW
  return undefined
}

/**
 * Says why Edit is off for the ticked items waiting for review, or nothing while they can be added
 * in bulk. One whose bank amount its currency can't hold needs that amount typed in, so a bulk add
 * would refuse the whole selection over it
 *
 * @param items - The ticked items waiting for review
 */
export function getReviewEditBlockReason(items: BankReviewItem[]): string | undefined {
  return items.some((item) => item.bank.amount === null) ? REVIEW_ITEMS_NEED_THEIR_OWN_AMOUNT : undefined
}

/**
 * The wording of the bulk edit's button: Apply for ledger transactions alone, and what is added and
 * updated once items waiting for review are ticked
 */
export function getBulkEditApplyLabel(ledgerCount: number, reviewCount: number): string {
  if (reviewCount === 0) return 'Apply'
  if (ledgerCount === 0) return `Add ${reviewCount} to ledger`
  return `Add ${reviewCount} and update ${ledgerCount}`
}

/**
 * The values a bulk add sends, read from the change the bulk edit holds
 *
 * Merchant and category are required by then, so the edit can't be applied without them. A note
 * taken off sends no note, since a new item has none to take off, and replacing tags sends the tags
 * chosen, since it has none to replace
 */
export function toBulkAddValues(fields: BulkEditFields): BulkAddReviewValues {
  return {
    merchant_id: fields.merchant_id ?? '',
    category_id: fields.category_id ?? '',
    ...(fields.add_tag_ids?.length ? { tag_ids: fields.add_tag_ids } : {}),
    ...(fields.notes ? { notes: fields.notes } : {}),
    ...(fields.dt ? { dt: fields.dt } : {}),
  }
}

/**
 * What skipped items add to a toast, or nothing when none was skipped. An item is skipped when it
 * changed since it was ticked
 */
function describeSkipped(skipped: number, verb: string): string {
  if (skipped === 0) return ''
  return ` ${countNoun(skipped, 'item')} couldn't be ${verb} and ${skipped === 1 ? 'still waits' : 'still wait'} for review.`
}

/**
 * What the toast says once a bulk add, and the update of any ledger transactions ticked beside it,
 * has gone through
 *
 * @param added - How many items were added to the ledger
 * @param skipped - How many items sent were skipped
 * @param updated - How many ledger transactions were updated, or null when none were ticked
 */
export function describeBulkAdd(added: number, skipped: number, updated: number | null): string {
  const addedText = `Added ${countNoun(added, 'item')} to your ledger`
  const updatedText = updated === null ? '' : ` and updated ${countNoun(updated, 'transaction')}`
  return `${addedText}${updatedText}.${describeSkipped(skipped, 'added')}`
}

/**
 * What the toast says once a press of Approve all has gone through, with the sentence a bulk add has
 * for its items, and one more when items are left to add
 *
 * @param added - How many items the press added to the ledger, as the server counted them
 * @param moreToAdd - Whether more items than one press adds are left to add
 */
export function describeApprovedAll(added: number, moreToAdd: boolean): string {
  if (added === 0) return 'No items were added to your ledger: none of the waiting items was ready to add any more.'
  const more = moreToAdd ? ' More items are left to add, so please press Approve all again.' : ''
  return `${describeBulkAdd(added, 0, null)}${more}`
}

/**
 * What the toast says for the server's answer to a press of Approve all, whether more items are left to add included
 */
export function describeApproveAllAnswer(answer: Pick<ApproveAllResult, 'added_ids' | 'more_to_add'>): string {
  return describeApprovedAll(answer.added_ids.length, answer.more_to_add)
}

/**
 * What the toast says for the server's answer to a press of Approve selected: how many ticked items went
 * in and how many still wait. One already added or dismissed elsewhere waits no more, so it isn't counted
 */
export function describeApproveSelectedAnswer(
  answer: Pick<ApproveSelectedResult, 'added_ids' | 'still_waiting_count'>,
): string {
  const added = answer.added_ids.length
  const waiting = answer.still_waiting_count
  if (added > 0) {
    const left =
      waiting === 1
        ? " 1 ticked item still waits for review, because it wasn't ready or it changed after you ticked it."
        : ` ${waiting} ticked items still wait for review, because they weren't ready or they changed after you ticked them.`
    return `${describeBulkAdd(added, 0, null)}${waiting === 0 ? '' : left}`
  }
  const reason =
    waiting > 0
      ? "none of the ticked items was ready, or they changed after you ticked them. They're still waiting for review."
      : 'none of the ticked items is waiting for review any more.'
  return `No items were added to your ledger: ${reason}`
}

/**
 * What the toast says once a press of Reapply updated rules has gone through
 *
 * @param changed - How many waiting items hold different values after the press, as the server counted them
 */
export function describeAppliedRules(changed: number): string {
  if (changed === 0) return 'Your import rules changed nothing on the waiting items.'
  return `Updated ${countNoun(changed, 'waiting item')} with your import rules.`
}

/**
 * What the error toast says when the items were added but the update of the ledger transactions
 * ticked beside them was then refused
 *
 * @param added - How many items were added to the ledger
 * @param reason - What the server said about the update
 */
export function describeAddedButNotUpdated(added: number, reason: string): string {
  return `Added ${countNoun(added, 'item')} to your ledger, but the app didn't update the ticked transactions. ${reason}`
}

/**
 * What the toast says once a bulk dismissal has gone through
 *
 * @param dismissed - How many items were dismissed
 * @param skipped - How many items sent were skipped
 */
export function describeBulkDismiss(dismissed: number, skipped: number): string {
  return `Dismissed ${countNoun(dismissed, 'item')}.${describeSkipped(skipped, 'dismissed')}`
}
