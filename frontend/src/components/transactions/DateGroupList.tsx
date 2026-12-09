import { useCallback, useId, useState, type MouseEvent } from 'react'
import type React from 'react'
import { AnimatePresence, motion } from 'motion/react'
import type { Category } from '@/api/categories'
import type { Transaction } from '@/api/transactions'
import { useMoneyFormatters } from '@/hooks/useMoneyFormatters'
import { getSignedAmountColor } from '@/utils/negativeAmount'
import { Checkbox } from '@/components/forms/Checkbox'
import { FxStatusBadge } from '@/components/tooltips/FxStatusBadge'
import TransactionRow, { type TransactionRowSelection } from '@/components/transactions/Row'
import { TRANSACTION_LIST_COLUMNS, TRANSACTION_LIST_SUBGRID } from '@/components/transactions/listLayout'
import { UPCOMING_DAY_TOTAL_COLOUR, UpcomingSection } from '@/components/transactions/UpcomingSection'
import type { GroupSelectionMark } from '@/components/transactions/bulk-edit/selection'
import {
  REACHES_ACROSS_TRANSACTION_CHECKBOX_RAIL,
  TRANSACTION_CHECKBOX_RAIL,
  TRANSACTION_CHECKBOX_RAIL_DURATION_S,
  TRANSACTION_CHECKBOX_RAIL_VARIABLE,
  TRANSACTION_CHECKBOX_RAIL_WIDTH,
  TRANSACTION_LIST_EASE,
  TRANSACTION_LIST_ENTER_DURATION_S,
  TRANSACTION_LIST_EXIT_DURATION_S,
  TRANSACTION_ROW_GAP_BELOW_PINNED_BARS_PX,
  TRANSACTION_ROW_SCROLL_MARGIN_VARIABLE,
} from '@/components/transactions/constants/transactionList'
import type { TransactionDateGroup, TransactionListAccount } from '@/components/transactions/types/transactionList'
import {
  getTransactionDateGroupFxStatus,
  getTransactionDateGroupTotal,
  getDayTotalFxStatusMessage,
  isTransactionAmountUnconverted,
} from '@/components/transactions/utils/transactionDateGroups'
import { getTransactionReadOnlyReason } from '@/components/transactions/utils/rowEditability'

/**
 * What a day heading needs while the list is in selection mode
 *
 * Absent outside it, which is also how the heading knows whether to offer a tick at all
 */
export interface TransactionDateHeadingSelection {
  /**
   * How the tick is marked, read against the rows the heading shows that the app allows editing.
   * Greyed as unselectable both when none of them can be edited at all and, with none of them
   * ticked, when the limit leaves no room to add any
   */
  mark: GroupSelectionMark

  // Takes whether the click that toggled the tick should clear the hover afterward, which the
  // heading decides off the raw event since only it has that
  onToggle: (clearsHover: boolean) => void
  onPointerMove: () => void
  onPointerLeave: () => void
}

// A pinned heading is a stacking context of its own, which keeps the FX badge's tooltip inside it, under
// the list toolbar that sticks above the headings. While a tooltip shows, whether from hover, keyboard
// focus or a tap that opened it, the heading rises over the toolbar so the tooltip is drawn whole.
// At rest a stuck heading sits over the row controls laid at 1 that scroll under it, and under the
// tooltips rows open at 40 and 50, so a row's tooltip opening down over the next day's heading stays readable
// rather than going under it
const DAY_HEADING_STICKY_CLASS = 'sticky z-20 hover:z-40 focus-within:z-40 has-[[aria-expanded=true]]:z-40'

/**
 * Returns whether a click came from an actual mouse, which is the only input that leaves a pointer
 * resting on the heading afterward for a later move to clear the hover preview. A touch tap and a
 * keyboard activation both lack that, so the heading clears the hover itself for either one
 */
function isMouseClick(event: MouseEvent): boolean {
  return event.nativeEvent instanceof PointerEvent && event.nativeEvent.pointerType === 'mouse'
}

/**
 * Renders grouped transaction rows with sticky date totals
 */
export default function TransactionDateGroupList({
  dateGroups,
  categoryMap,
  accountMap,
  fixedAccount,
  currency,
  listRevealKey,
  stickyTop,
  prefersReducedMotion,
  skipEnterAnimation = false,
  upcomingDateGroups,
  today,
  isUpcomingExpanded = false,
  onToggleUpcoming,
  isSelecting = false,
  buildRowSelection,
  buildHeadingSelection,
  onShowReview,
  onEditTransaction,
}: {
  dateGroups: TransactionDateGroup[]
  categoryMap: Map<string, Category>
  accountMap: Map<string, TransactionListAccount>
  fixedAccount?: TransactionListAccount
  currency: string
  listRevealKey: number
  stickyTop: number
  prefersReducedMotion: boolean | null
  // Makes a newly added row or group appear without the grow in, used for a lazy loaded page of rows
  skipEnterAnimation?: boolean

  // Days after the user's today, shown above the others in the collapsible Upcoming section, whose
  // open state the caller holds because it decides which rows a selection runs along
  upcomingDateGroups?: TransactionDateGroup[]
  // The user's today as "YYYY-MM-DD", which the Upcoming header reads its dates against
  today?: string
  isUpcomingExpanded?: boolean
  onToggleUpcoming?: () => void
  // Opens the rail the checkbox sits in, which the import preview never asks for
  isSelecting?: boolean
  buildRowSelection?: (transactionId: string, isReadOnly: boolean) => TransactionRowSelection
  // Takes the transactions one heading shows, which is what its tick covers
  buildHeadingSelection?: (shownTransactionIds: string[]) => TransactionDateHeadingSelection

  // Goes to a row's waiting correction or removal in the review block. Absent where there is no
  // block, such as the import preview. That leaves the rows without a Needs review marker
  onShowReview?: (reviewItemId: string) => void
  onEditTransaction: (transaction: Transaction) => void
}) {
  const { formatMovedCurrency } = useMoneyFormatters()
  const [dayHeadingHeight, setDayHeadingHeight] = useState(0)

  // Every pinned heading is the same height, so the first one stands for them all. Measured rather than
  // fixed, since its text grows with the browser's font size
  const measureDayHeading = useCallback((heading: HTMLDivElement | null) => {
    if (!heading) return undefined
    const observer = new ResizeObserver(() => setDayHeadingHeight(heading.offsetHeight))
    observer.observe(heading)
    return () => observer.disconnect()
  }, [])

  // Each day's heading names the date its rows are described by. The Upcoming days and the rest are
  // drawn apart, so each set gets ids of its own
  const dayHeadingIdPrefix = useId()
  const dayHeadingId = (isUpcoming: boolean, index: number) =>
    `${dayHeadingIdPrefix}-${isUpcoming ? 'upcoming' : 'day'}-${index}`

  // Inside the open Upcoming section the headings stay in place, since its own header is what sticks
  // there, and a heading stuck at the same height would slide over it. Their totals take the section's
  // muted colour rather than the colours of money in and out, since none of it counts yet. A row there
  // with no rate says the rate is not published yet, and its heading's FX badge is neutral rather than
  // red, since a rate that does not exist yet is no failure
  function renderDateGroups(groups: TransactionDateGroup[], isUpcoming = false) {
    // initial={false} suppresses the first render and the whole-list swap on filter changes, so a group
    // only animates here when it is genuinely added (a new day's first transaction) or removed (its last
    // transaction deleted) while the list stays mounted
    return (
      <AnimatePresence initial={false}>
        {groups.map(({ dateLabel, transactions }, groupIndex) => {
          const dailyTotal = getTransactionDateGroupTotal(transactions, fixedAccount)
          const dayFxStatus = getTransactionDateGroupFxStatus(transactions, currency, fixedAccount)
          // A day that netted to zero moved nothing, so it takes the neutral colour rather than the positive colour
          const dailyColor = isUpcoming ? UPCOMING_DAY_TOTAL_COLOUR : getSignedAmountColor(dailyTotal)
          const headingSelection = buildHeadingSelection?.(transactions.map((transaction) => transaction.id))
          return (
            <motion.div
              key={`${dateLabel}-${listRevealKey}`}
              className={TRANSACTION_LIST_SUBGRID}
              initial={skipEnterAnimation ? false : prefersReducedMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={
                prefersReducedMotion
                  ? { opacity: 0, transition: { duration: 0 } }
                  : {
                      opacity: 0,
                      height: 0,
                      overflow: 'hidden',
                      transition: { duration: TRANSACTION_LIST_EXIT_DURATION_S, ease: TRANSACTION_LIST_EASE },
                    }
              }
              transition={{
                duration: prefersReducedMotion ? 0 : TRANSACTION_LIST_ENTER_DURATION_S,
                ease: TRANSACTION_LIST_EASE,
              }}
            >
              <div
                data-testid="day-heading"
                ref={!isUpcoming && groupIndex === 0 ? measureDayHeading : undefined}
                className={`${isUpcoming ? 'relative' : DAY_HEADING_STICKY_CLASS} flex items-center justify-between rounded-lg py-2 pr-3 min-[750px]:col-span-full`}
                style={{
                  top: isUpcoming ? undefined : stickyTop,
                  background: 'var(--app-input-bg)',
                  borderBottom: '1px solid var(--app-border)',
                  ...REACHES_ACROSS_TRANSACTION_CHECKBOX_RAIL,
                  // The rail on top of the same padding the other side carries as pr-3, so the label
                  // starts level with the category icon under it
                  paddingLeft: `calc(0.75rem + ${TRANSACTION_CHECKBOX_RAIL})`,
                }}
              >
                {/* Laid over the rail the way a row's tick is, so it takes none of the list's columns
                  and lines up with the ticks below it, while staying inside the heading's own bar */}
                <AnimatePresence initial={false}>
                  {headingSelection && (
                    <motion.span
                      key="heading-checkbox"
                      className="absolute inset-y-0 left-0 flex items-center justify-center"
                      style={{ width: TRANSACTION_CHECKBOX_RAIL_WIDTH }}
                      initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.72 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.72 }}
                      transition={{
                        duration: prefersReducedMotion ? 0 : TRANSACTION_CHECKBOX_RAIL_DURATION_S,
                        ease: TRANSACTION_LIST_EASE,
                      }}
                      // On a move rather than on entry, since a stuck heading travels under a still
                      // pointer as the list scrolls and would otherwise light each day it passed
                      onMouseMove={headingSelection.onPointerMove}
                      onMouseLeave={headingSelection.onPointerLeave}
                    >
                      <Checkbox
                        checked={headingSelection.mark === 'all'}
                        indeterminate={headingSelection.mark === 'some'}
                        disabled={headingSelection.mark === 'unselectable'}
                        // The heading's bar is the colour an empty box fills with by default, so the
                        // box takes the page colour instead and reads as a well cut into the bar
                        uncheckedBackground="var(--app-bg)"
                        // Says the rows it covers rather than the day, since the list loads a page at
                        // a time and the last heading usually stands over only part of its day
                        label={`Select the transactions shown on ${dateLabel}`}
                        onChange={(event) => headingSelection.onToggle(!isMouseClick(event))}
                      />
                    </motion.span>
                  )}
                </AnimatePresence>

                <p
                  id={dayHeadingId(isUpcoming, groupIndex)}
                  className="text-sm font-semibold uppercase tracking-wide"
                  style={{ color: 'var(--app-text-subtle)' }}
                >
                  {dateLabel}
                </p>
                <div className="flex items-center gap-1.5">
                  {dayFxStatus && (
                    <FxStatusBadge
                      label={`FX status for ${dateLabel}`}
                      fxStatus={dayFxStatus}
                      getMessage={() => getDayTotalFxStatusMessage(isUpcoming)}
                      tone={isUpcoming ? 'gray' : undefined}
                    />
                  )}
                  <p
                    className="font-financial text-sm font-medium"
                    data-testid="day-total"
                    style={{ color: dailyColor }}
                  >
                    {formatMovedCurrency(dailyTotal, currency)}
                  </p>
                </div>
              </div>

              <AnimatePresence initial={false}>
                {/* A split transaction's parts follow its row, always open, and the day's total above
                    counts the split transaction alone */}
                {transactions
                  .flatMap((parent) => [
                    { transaction: parent, isLastSplitPart: false },
                    ...(parent.parts ?? []).map((part, index, parts) => ({
                      transaction: part,
                      isLastSplitPart: index === parts.length - 1,
                    })),
                  ])
                  .map(({ transaction, isLastSplitPart }) => {
                    const category = categoryMap.get(transaction.category_id)
                    const rowAccount = fixedAccount ?? accountMap.get(transaction.account_id)

                    // Always from the full account list, since the counterparty account of a transfer is
                    // often an account the current view is not showing
                    const counterpartyAccount = transaction.counterparty_account_id
                      ? accountMap.get(transaction.counterparty_account_id)
                      : undefined
                    const readOnlyReason = getTransactionReadOnlyReason(
                      transaction,
                      accountMap,
                      categoryMap,
                      fixedAccount,
                    )
                    // A part is selected with its split transaction: it shows the split's mark, a press on
                    // it ticks the split, and it has no tick of its own
                    const rowSelection = buildRowSelection?.(
                      transaction.split_parent_id ?? transaction.id,
                      Boolean(readOnlyReason),
                    )
                    return (
                      <TransactionRow
                        key={transaction.id}
                        selection={
                          rowSelection && transaction.split_parent_id
                            ? { ...rowSelection, hidesTick: true }
                            : rowSelection
                        }
                        accountInstitution={rowAccount?.institution}
                        accountName={rowAccount?.name}
                        counterpartyAccountName={counterpartyAccount?.name}
                        category={category}
                        currency={transaction.currency}
                        readOnlyReason={readOnlyReason}
                        hidesReadOnlyReason={
                          readOnlyReason !== undefined && readOnlyReason === rowAccount?.read_only_reason
                        }
                        fxNote={
                          isTransactionAmountUnconverted(transaction, fixedAccount)
                            ? isUpcoming
                              ? 'rateNotPublished'
                              : 'unavailable'
                            : undefined
                        }
                        fxWithheldReason={transaction.withheld_reason}
                        transaction={transaction}
                        prefersReducedMotion={prefersReducedMotion}
                        skipEnterAnimation={skipEnterAnimation}
                        dateHeadingId={dayHeadingId(isUpcoming, groupIndex)}
                        onShowReview={onShowReview}
                        onOpen={onEditTransaction}
                        splitPartCount={transaction.is_split ? transaction.parts?.length : undefined}
                        isSplitPart={Boolean(transaction.split_parent_id)}
                        isLastSplitPart={isLastSplitPart}
                      />
                    )
                  })}
              </AnimatePresence>
            </motion.div>
          )
        })}
      </AnimatePresence>
    )
  }

  return (
    <motion.div
      // The list's five tracks, never added to. Selection mode opens a rail beside them instead, because
      // a checkbox column would have to appear and disappear with the checkbox, and a row still
      // animating one out against a list that has already dropped the column has nowhere to put its
      // content but a second line
      className={TRANSACTION_LIST_COLUMNS}
      style={
        {
          paddingLeft: TRANSACTION_CHECKBOX_RAIL,
          // A row scrolled into view clears the toolbar and the day heading pinned below it
          [TRANSACTION_ROW_SCROLL_MARGIN_VARIABLE]: `${stickyTop + dayHeadingHeight + TRANSACTION_ROW_GAP_BELOW_PINNED_BARS_PX}px`,
        } as React.CSSProperties
      }
      initial={false}
      animate={{
        [TRANSACTION_CHECKBOX_RAIL_VARIABLE]: isSelecting ? TRANSACTION_CHECKBOX_RAIL_WIDTH : '0rem',
      }}
      transition={{
        duration: prefersReducedMotion ? 0 : TRANSACTION_CHECKBOX_RAIL_DURATION_S,
        ease: TRANSACTION_LIST_EASE,
      }}
    >
      {upcomingDateGroups && today && onToggleUpcoming && (
        <UpcomingSection
          transactionDates={upcomingDateGroups.flatMap((group) =>
            group.transactions.map((transaction) => transaction.dt),
          )}
          today={today}
          expanded={isUpcomingExpanded}
          onToggle={onToggleUpcoming}
          gridClassName={TRANSACTION_LIST_SUBGRID}
          // Where the day headings stick, below the strip of page colour the toolbar draws under itself,
          // which would otherwise cover the top edge of the box
          stickyTop={stickyTop}
        >
          {renderDateGroups(upcomingDateGroups, true)}
        </UpcomingSection>
      )}
      {renderDateGroups(dateGroups)}
    </motion.div>
  )
}
