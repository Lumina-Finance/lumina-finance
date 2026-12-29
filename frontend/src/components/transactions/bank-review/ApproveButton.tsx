import type { BankReviewRules } from '@/api/bank-sync'
import { Crossfade } from '@/components/loading/Crossfade'
import { NamedSpinner } from '@/components/loading/PendingLabel'
import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'
import {
  getApproveAllReason,
  getApproveSelectedReason,
  getReadyTickedItems,
  type TickedReviewItem,
} from '@/components/transactions/utils/bankReview'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import { countNoun } from '@/utils/bankSync'

type ApproveButtonProps = {
  /** What the saved values hold, from the first page of the list */
  rules: Pick<BankReviewRules, 'any_addable' | 'read_only_reason'>

  /** The new items the user ticked. With any, the button approves only those */
  tickedItems: TickedReviewItem[]

  /** Which of the button's presses runs, or null while neither does. The button is held off and shows a spinner */
  approving: 'all' | 'selected' | null

  /** Set while the other press of the block runs. The button is held off with no reason and no spinner */
  isHeldOff: boolean
  onApprove: () => void
}

/** How many ticked items a press adds, against how many are ticked when some aren't ready */
function describeTickedAdd(tickedItems: TickedReviewItem[]): string {
  const readyCount = getReadyTickedItems(tickedItems).length
  const ticked = countNoun(tickedItems.length, 'ticked item')
  return `Adds ${readyCount === tickedItems.length ? ticked : `${readyCount} of ${ticked}`} to your ledger`
}

/**
 * Adds every waiting item whose saved values hold a merchant and a category to the ledger at once, or
 * only the ticked ones while any is ticked. It stays focusable while greyed and says why on hover and on
 * keyboard focus
 *
 * From 640px the button is as wide as its label. When the label changes, "Approve" stays as it is while
 * the word after it fades into the new one and the width eases, as Export's word does. On a phone the
 * button spans the rows' width with its label in the middle, so "Approve" slides to its new place
 */
export function ApproveButton({ rules, tickedItems, approving, isHeldOff, onApprove }: ApproveButtonProps) {
  const isApproving = approving !== null
  const isBusy = isApproving || isHeldOff
  const readOnlyReason = useReadOnlyReason()
  // A tick or an untick while a press runs leaves the button naming that press
  const hasTicked = approving ? approving === 'selected' : tickedItems.length > 0
  const scope = hasTicked ? 'selected' : 'all'
  const label = `Approve ${scope}`
  const reason = hasTicked ? getApproveSelectedReason(tickedItems) : getApproveAllReason(rules)

  return (
    <DisabledReasonButton
      type="button"
      className="app-secondary-button relative h-11 w-full shrink-0 justify-center whitespace-nowrap px-4 text-sm sm:h-8 sm:w-auto sm:justify-start"
      aria-busy={isApproving}
      disabled={isBusy}
      disabledReason={isBusy ? null : (readOnlyReason ?? reason)}
      // A ticked item may be out of sight in a closed block, or not ready, so the button says how many it adds
      hint={hasTicked && !isBusy ? describeTickedAdd(tickedItems) : null}
      onClick={onApprove}
    >
      <Crossfade swapKey={isApproving ? 'pending' : label} fitToWidth>
        {isApproving ? (
          // The unseen label keeps the button's width while the spinner stands in for it
          <span className="grid place-items-center">
            <span aria-hidden className="invisible [grid-area:1/1]">
              {label}
            </span>
            <span className="flex [grid-area:1/1]">
              <NamedSpinner name={label} />
            </span>
          </span>
        ) : (
          <span>
            Approve <span data-crossfade-word="">{scope}</span>
          </span>
        )}
      </Crossfade>
    </DisabledReasonButton>
  )
}
