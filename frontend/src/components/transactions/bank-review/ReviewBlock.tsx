import { useId, useRef, type Ref } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ChevronDown, FileText, Landmark, ListOrdered, PauseCircle, Sparkles, TriangleAlert } from 'lucide-react'
import type { BankReviewItem, BankReviewRules } from '@/api/bank-sync'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { useMoneyFormatters } from '@/hooks/useMoneyFormatters'
import { Checkbox } from '@/components/forms/Checkbox'
import { HintButton } from '@/components/tooltips/HintButton'
import { CONTENT_EASE_CURVE, QUICK_EASE_S } from '@/utils/widthEase'
import { describeTickLimit } from '@/components/transactions/bulk-edit/reviewSelection'
import type { RowSelectionMark } from '@/components/transactions/bulk-edit/selection'
import { ApplyRulesButton } from '@/components/transactions/bank-review/ApplyRulesButton'
import { ApproveButton } from '@/components/transactions/bank-review/ApproveButton'
import { DetailPhrases } from '@/components/transactions/bank-review/DetailPhrases'
import { ReadFailureNotice, type BankReadFailure } from '@/components/transactions/bank-review/ReadFailureNotice'
import {
  BANK_BOX_CLASS,
  BANK_BOX_EDGE_CLASS,
  REVIEW_MOTION,
  SHARES_LINE_QUERY,
} from '@/components/transactions/constants/bankReview'
import {
  DEFAULT_TRANSACTION_CATEGORY_ICON,
  ICON_SLOT_BESIDE_THE_CHECKBOX_RAIL,
  TEXT_INSET_PAST_THE_CHECKBOX_RAIL,
  TRANSACTION_CHECKBOX_RAIL_DURATION_S,
  TRANSACTION_CHECKBOX_RAIL_VARIABLE,
  TRANSACTION_CHECKBOX_RAIL_WIDTH,
  TRANSACTION_LIST_EASE,
} from '@/components/transactions/constants/transactionList'
import { useFocusAfterRetry } from '@/components/transactions/hooks/useFocusAfterRetry'
import {
  describeReviewRow,
  formatReviewDate,
  getReviewItemAmount,
  type BacklogNotice,
  type TickedReviewItem,
} from '@/components/transactions/utils/bankReview'

// How many items show before the block is opened, so a long backlog doesn't push the ledger away
export const COLLAPSED_ITEM_COUNT = 4

// What a failed read of the items calls them in its notice
const ITEMS_SUBJECT = 'Bank items to review'

// How a row out of view leaves as the block closes, the way every row leaves for a reader who asks for
// less motion, so closing on hundreds of loaded items animates only the rows anyone can see
const LEAVE_AT_ONCE = REVIEW_MOTION.reduced.leave

// What the block says starts level with the day headings' dates, moving past the checkbox rail as the
// list opens it in selection mode. The block's own rows keep the rail open while a new item waits,
// since its checkbox always shows there
const PAST_THE_RAIL = { paddingLeft: TEXT_INSET_PAST_THE_CHECKBOX_RAIL }

/** The account a bank item belongs to, as its row names it and writes its amount */
export type ReviewItemAccount = {
  name: string
  currency: string
}

/**
 * What the block needs for its rows' checkboxes. Only new items can be ticked, since a correction or
 * a removal is decided beside its ledger transaction
 */
export type ReviewRowSelection = {
  /** How a new item's row is marked once any pending shift-click is taken into account */
  markFor: (itemId: string) => RowSelectionMark

  /** False once the selection is full and the item isn't in it, or while the server keeps its account read-only */
  isSelectable: (itemId: string) => boolean

  /** Why the server keeps the item's account read-only, or undefined */
  readOnlyReasonFor?: (itemId: string) => string | undefined
  onToggle: (itemId: string, withShift: boolean) => void
  onPointerEnter: (itemId: string) => void
  onPointerLeaveList: () => void
}

type BankReviewBlockProps = {
  /** The items loaded so far, newest first, each of an account the caller can name */
  items: BankReviewItem[]

  /** Every item waiting in scope, loaded or not. The header counts them */
  total: number

  /** Set while the items have never loaded. The block says so in place of its count and rows */
  itemsFailure: BankReadFailure | null

  /** Takes the button that reads the items again. A Needs review marker focuses it while they can't load */
  itemsRetryRef: Ref<HTMLButtonElement>
  accountFor: (accountId: string) => ReviewItemAccount

  /** The icon of a category the user has, or undefined while categories load or for one since deleted */
  categoryIconFor: (categoryId: string) => string | undefined

  /** Left out on an account's own page, since every item there is that account's */
  showAccountNames: boolean

  /** Today as "YYYY-MM-DD" in the user's profile timezone. It decides whether a date shows its year */
  today: string
  backlogNotice: BacklogNotice | null

  /** Set while the backlogs the notice reads have never loaded */
  backlogFailure: BankReadFailure | null
  expanded: boolean
  onToggleExpanded: () => void

  /** The rows on screen as the block last closed, or null to collapse every row that leaves. Those rows collapse while the rest leave at once */
  rowsInViewAtClose: ReadonlySet<string> | null

  /** Called once every row that was leaving has gone */
  onRowsLeft: () => void

  /** More items wait to load. That happens as the open block's end comes into view */
  hasMoreItems: boolean
  isLoadingMore: boolean
  loadMoreSentinelRef: (element: HTMLDivElement | null) => void

  /** Makes newly mounted rows appear without growing in, used for a page of items that just loaded */
  skipEnterAnimation: boolean

  /** The item a Needs review marker just went to, ringed for a moment so the eye finds it */
  highlightedId: string | null

  /** Set while a Needs review marker's request is still going to its item */
  isGoingToItem: boolean

  /** Takes each row as it mounts and null as it goes, for scrolling to and focusing an item */
  registerRow: (itemId: string, row: HTMLDivElement | null) => void

  /** Opens an item for review */
  onOpenItem: (item: BankReviewItem) => void

  /** The ticks of the new items. Each new item's row shows a checkbox */
  selection: ReviewRowSelection

  /** Set while the transaction list is in selection mode. A new item's row then ticks it rather than opening it */
  rowsTick: boolean

  /**
   * The button that approves every item, or the ticked ones, and the offer to apply the rules again.
   * Their rules come from the first page of the list and are null while that page has none. Both are left
   * out then. Only one press runs at a time, and `busy` says which, so the other button is held off
   */
  ruleActions?: {
    rules: BankReviewRules | null
    busy: 'all' | 'selected' | 'apply' | null

    /** The ticked new items. With any, the button approves only those */
    tickedItems: TickedReviewItem[]

    /**
     * Whether the person applies their rules themselves, so the offer's button applies the rules rather than
     * reapplying updated ones
     */
    appliesRulesByHand?: boolean
    onApprove: () => void

    /** Puts the waiting items through the rules again, offered once the rules changed */
    onApplyRules: () => void
  }

  prefersReducedMotion: boolean | null
}

/**
 * The bank items waiting for review above the transaction list: new items, corrections and removals
 * that stay outside the ledger and every balance until the user acts on them
 *
 * Each row opens its item for review. Rows grow in and collapse out with the list's day groups, except that closing the block collapses only
 * the rows on screen. A read that fails is said inside the block, under its title, rather than
 * leaving it empty
 */
export function BankReviewBlock({
  items,
  total,
  itemsFailure,
  itemsRetryRef,
  accountFor,
  categoryIconFor,
  showAccountNames,
  today,
  backlogNotice,
  backlogFailure,
  expanded,
  onToggleExpanded,
  rowsInViewAtClose,
  onRowsLeft,
  hasMoreItems,
  isLoadingMore,
  loadMoreSentinelRef,
  skipEnterAnimation,
  highlightedId,
  isGoingToItem,
  registerRow,
  onOpenItem,
  selection,
  rowsTick,
  ruleActions,
  prefersReducedMotion,
}: BankReviewBlockProps) {
  const { formatMovedCurrency } = useMoneyFormatters()
  const titleId = useId()
  const listId = useId()
  const visibleItems = expanded ? items : items.slice(0, COLLAPSED_ITEM_COUNT)
  const opensRail = rowsTick || visibleItems.some((item) => item.kind === 'new')
  const toggleLabel = expanded ? 'Show fewer' : `Show all ${total.toLocaleString()}`
  const { collapsed, enterTransition, leave } = REVIEW_MOTION[prefersReducedMotion ? 'reduced' : 'full']

  // Items that load on a retry take focus on their first row, as a Needs review marker's item does,
  // and a pause status on its notice, or on the title when it has nothing to say
  const headingRef = useRef<HTMLHeadingElement>(null)
  const backlogNoticeRef = useRef<HTMLParagraphElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const itemsFailureRef = useRef<HTMLDivElement>(null)
  const backlogFailureRef = useRef<HTMLDivElement>(null)
  useFocusAfterRetry(itemsFailure !== null, itemsFailureRef, () =>
    listRef.current?.querySelector<HTMLElement>('[role="listitem"]'),
  )
  useFocusAfterRetry(backlogFailure !== null, backlogFailureRef, () => backlogNoticeRef.current ?? headingRef.current)

  // Beside the line under the header, or on a line of its own under it on a phone, so the header keeps
  // only the title, the count and the caret, and the button ends where the rows' amounts end
  const approveButton = ruleActions?.rules && itemsFailure === null && (
    <ApproveButton
      rules={ruleActions.rules}
      tickedItems={ruleActions.tickedItems}
      approving={ruleActions.busy === 'apply' ? null : ruleActions.busy}
      isHeldOff={ruleActions.busy === 'apply'}
      onApprove={ruleActions.onApprove}
    />
  )
  const offersApplyRules = Boolean(ruleActions?.rules?.changed) && itemsFailure === null

  // Set while auto-match is on and the person hasn't filed enough imported transactions for it to start
  const autoMatchProgress = itemsFailure === null ? ruleActions?.rules?.auto_match_progress : null
  // Once the rules apply and the offer collapses, focus on its link moves to the title rather than the page
  const rulesOfferRef = useRef<HTMLDivElement>(null)
  useFocusAfterRetry(offersApplyRules, rulesOfferRef, () => headingRef.current)

  // Beside the sentence from the small breakpoint. Under it, on a phone, the notice leads the block and
  // the button goes over the first row
  const sharesLine = useMediaQuery(SHARES_LINE_QUERY)

  // Each notice grows in and collapses out under the title, its room kept inside it
  const notice = {
    className: 'overflow-hidden',
    initial: { height: 0, opacity: 0 },
    animate: { height: 'auto', opacity: 1 },
    exit: leave,
    transition: enterTransition,
  }

  const autoMatchNotice = autoMatchProgress && (
    <motion.div key="auto-match-progress" {...notice}>
      <div className="px-3 pb-2" style={PAST_THE_RAIL}>
        {/* Laid out as the backlog notice is, in the info tone InfoCallout uses, since it only informs */}
        <p
          className="flex items-start gap-2 rounded-lg px-3 py-2 text-sm"
          style={{ background: 'var(--app-accent-soft)', color: 'var(--app-text)' }}
        >
          <Sparkles size={16} aria-hidden className="mt-0.5 shrink-0" style={{ color: 'var(--app-accent)' }} />
          <span>
            {/* A no-break space keeps the number with what it counts when the line wraps */}
            Auto-match starts once you&apos;ve filed {autoMatchProgress.needed.toLocaleString()}&nbsp;imported
            transactions.
          </span>
        </p>
      </div>
    </motion.div>
  )

  const HeaderIcon = items.some((item) => item.source === 'file') ? FileText : Landmark

  return (
    <section
      aria-labelledby={titleId}

      // Read by a browser test waiting for a marker's request to end, since closing the block until
      // then opens it again
      data-going-to-item={isGoingToItem ? 'true' : 'false'}
      className={BANK_BOX_CLASS}
      style={{ background: 'var(--app-review-bg)' }}
    >
      {/* As tall as the Upcoming box's header, with the caret's button reaching into the room above and
          below its line, so the caret itself sits 12px from the edge as Upcoming's chevron does */}
      <div className="flex h-10 items-center gap-3 pl-3 pr-1">
        <span className="flex shrink-0" style={{ width: ICON_SLOT_BESIDE_THE_CHECKBOX_RAIL }}>
          {/* A bank for a list of bank items, and a file once any row of an imported file waits in it */}
          <HeaderIcon size={16} aria-hidden style={{ color: 'var(--app-warning-text)' }} />
        </span>
        {/* Titled like the page's other cards. Focusable once a retry succeeds, but never a tab stop */}
        <h2 ref={headingRef} id={titleId} tabIndex={-1} className="app-label leading-6 focus:outline-none">
          Waiting for review
        </h2>

        {/* Left out while the items can't load, since nothing is known to count */}
        {itemsFailure === null && (
          <span
            data-testid="review-count"
            className="rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums"
            style={{ background: 'var(--app-warning-text)', color: 'var(--app-review-count-text)' }}
          >
            {total.toLocaleString()}
          </span>
        )}

        <div className="ml-auto flex shrink-0 items-center">
          {/* The caret opens and closes the list, up here so a long list closes from where it starts, not
              from its end, and ends the header's first row like the chevron of the app's other collapsible
              sections. It stays mounted as the list changes, so keyboard focus stays on it through both.
              It turns over as they do, and its name says what pressing it does */}
          {/* Grows in when the backlog passes the rows shown, and shrinks away when it falls back under */}
          <AnimatePresence initial={false}>
            {total > COLLAPSED_ITEM_COUNT && (
              <motion.span
                key="toggle"
                className="inline-flex shrink-0"
                initial={{ opacity: 0, scale: 0.8 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.8 }}
                transition={{ duration: prefersReducedMotion ? 0 : QUICK_EASE_S, ease: CONTENT_EASE_CURVE }}
              >
                <HintButton
                  aria-expanded={expanded}
                  aria-controls={listId}
                  aria-label={toggleLabel}
                  hint={toggleLabel}
                  onClick={onToggleExpanded}
                  className="app-icon-button"
                >
                  <ChevronDown
                    size={16}
                    aria-hidden
                    className={`transition-transform motion-reduce:transition-none ${expanded ? 'rotate-180' : ''}`}
                  />
                </HintButton>
              </motion.span>
            )}
          </AnimatePresence>
        </div>
      </div>
      {/* On a phone the Auto-match notice leads the block, and Approve all closes it over the first row */}
      {!sharesLine && <AnimatePresence initial={false}>{autoMatchNotice}</AnimatePresence>}
      <div className="flex items-center gap-3 px-3 pb-2" style={PAST_THE_RAIL}>
        {/* As large as the rows' detail lines under it, so it doesn't read as fine print beside them */}
        <p className="min-w-0 flex-1 text-sm" style={{ color: 'var(--app-text-muted)' }}>
          Imported items stay out of every balance until you add them to your ledger.
        </p>
        {/* Held as a flex item, so a spinner in place of the label can't shift the button off the line a
            label's baseline put it on */}
        {sharesLine && approveButton && <div className="flex shrink-0">{approveButton}</div>}
      </div>

      <AnimatePresence initial={false}>
        {offersApplyRules && ruleActions && (
          <motion.div key="rules-offer" {...notice}>
            <div className="px-3 pb-2" style={PAST_THE_RAIL}>
              {/* Padded as the backlog notice is, with the link that answers the sentence at the line's end,
                  its label 12px in from the right as the icon is from the left. The link's own 2px of room
                  for its focus ring comes off the right padding. On a phone the offer wraps to a line of its
                  own under the icon and the sentence, a button across the tint's padded width, drawn as Approve
                  all is and placed as InfoCallout's action is */}
              <div
                ref={rulesOfferRef}
                className="flex flex-wrap items-start gap-x-2 gap-y-1.5 rounded-lg py-2 px-3 text-sm sm:flex-nowrap sm:pr-2.5"
                style={{ background: 'var(--app-warning-soft)', color: 'var(--app-text)' }}
              >
                {/* Sized and spaced as InfoCallout's icon is, 16px and 8px from the sentence, so the block's tinted
                    notices read beside the 14px detail lines of the rows under them and set their icons the same
                    way. A 2px drop centres the icon on the sentence's 20px first line */}
                <ListOrdered
                  size={16}
                  aria-hidden
                  className="mt-0.5 shrink-0"
                  style={{ color: 'var(--app-warning-text)' }}
                />
                {/* A polite status, so a screen reader hears it arrive. It holds for an item never put through the
                    rules, and for one filled before a rule, a setting or how the app applies rules changed */}
                <p role="status" className="min-w-0 flex-1">
                  Some items here haven&apos;t been through your current import rules.
                </p>
                <ApplyRulesButton
                  label={ruleActions.appliesRulesByHand ? 'Apply rules' : undefined}
                  isApplying={ruleActions.busy === 'apply'}
                  isHeldOff={ruleActions.busy === 'all' || ruleActions.busy === 'selected'}
                  onApply={ruleActions.onApplyRules}
                />
              </div>
            </div>
          </motion.div>
        )}
        {sharesLine && autoMatchNotice}
        {backlogNotice && (
          <motion.div key="backlog" {...notice}>
            <div className="px-3 pb-2" style={PAST_THE_RAIL}>
              {/* Focusable once a retry succeeds, but never a tab stop */}
              <p
                ref={backlogNoticeRef}
                tabIndex={-1}
                className="flex items-start gap-2 rounded-lg px-3 py-2 text-sm focus:outline-none"
                style={{ background: 'var(--app-warning-soft)', color: 'var(--app-text)' }}
              >
                {backlogNotice.tone === 'paused' ? (
                  <PauseCircle
                    size={16}
                    aria-hidden
                    className="mt-0.5 shrink-0"
                    style={{ color: 'var(--app-warning-text)' }}
                  />
                ) : (
                  <TriangleAlert
                    size={16}
                    aria-hidden
                    className="mt-0.5 shrink-0"
                    style={{ color: 'var(--app-warning-text)' }}
                  />
                )}
                <span>{backlogNotice.text}</span>
              </p>
            </div>
          </motion.div>
        )}
        {backlogFailure && (
          <motion.div key="backlog-failure" {...notice}>
            <div ref={backlogFailureRef} className="px-3 pb-2" style={PAST_THE_RAIL}>
              <ReadFailureNotice subject="Sync pause status" failure={backlogFailure} />
            </div>
          </motion.div>
        )}
        {itemsFailure && (
          <motion.div key="items-failure" {...notice}>
            <div ref={itemsFailureRef} className="px-3 pb-2" style={PAST_THE_RAIL}>
              <ReadFailureNotice subject={ITEMS_SUBJECT} failure={itemsFailure} retryRef={itemsRetryRef} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* On a phone Approve all sits over the first row, across the rows' width as Reapply updated rules
          does. It stays a flex item, so a spinner in place of the label can't change its width */}
      {!sharesLine && approveButton && (
        <div className="flex px-3 pb-2" style={PAST_THE_RAIL}>
          {approveButton}
        </div>
      )}

      {/* One list, so a screen reader counts every loaded item, with each row past the first few
          growing in as the block opens. The last row meets the box's bottom edge, as the Upcoming box's does.
          The rail opens over these rows alone while a new item waits, and with the list's in selection mode */}
      <motion.div
        ref={listRef}
        id={listId}
        role="list"
        onMouseLeave={selection.onPointerLeaveList}
        initial={false}
        animate={{ [TRANSACTION_CHECKBOX_RAIL_VARIABLE]: opensRail ? TRANSACTION_CHECKBOX_RAIL_WIDTH : '0rem' }}
        transition={{
          duration: prefersReducedMotion ? 0 : TRANSACTION_CHECKBOX_RAIL_DURATION_S,
          ease: TRANSACTION_LIST_EASE,
        }}
      >
        {/* A leaving row reads which rows were on screen from here rather than from its own props,
            since those stop updating once it has left the list */}
        <AnimatePresence initial={false} custom={rowsInViewAtClose} onExitComplete={onRowsLeft}>
          {visibleItems.map((item, index) => {
            // The last row's fill and rings curve with the box's bottom corners, so the box doesn't cut them off
            const rowShape = index === visibleItems.length - 1 ? 'rounded-b-lg' : ''
            const account = accountFor(item.account_id)
            const amount = getReviewItemAmount(item, account.currency, formatMovedCurrency)
            const text = describeReviewRow(item)
            const icon = (text.categoryId && categoryIconFor(text.categoryId)) || DEFAULT_TRANSACTION_CATEGORY_ICON
            const details = [formatReviewDate(item.bank.date, today), showAccountNames && account.name]

            // A new item has a checkbox, and every row makes room for the box so the text of corrections
            // and removals lines up with the rest. A press anywhere on the row ticks it too in selection
            // mode, and opens the item otherwise. A range being picked takes the hover wash made for a
            // shaded surface, since the plain hover fill matches this card in light
            const tick = item.kind === 'new' ? selection : null
            const rowTick = rowsTick ? tick : null
            const mark = tick ? tick.markFor(item.id) : 'none'
            const isSelectable = tick ? tick.isSelectable(item.id) : false
            const selectionBackground =
              mark === 'selected'
                ? 'var(--app-accent-soft)'
                : mark === 'pending'
                  ? 'var(--app-hover-on-surface-soft)'
                  : undefined

            const content = (
              // Laid out as a ledger row is, with its sizes at each width: the category's icon, the lines of
              // text and the amount. From 750px wide the category sits over the merchant, the date and the
              // account follow the merchant on its line, since the block's rows aren't grouped under days,
              // and the amount centres on the two lines. On a phone the merchant comes first with the
              // amount level with it, then the category and then the date and the account, each on a line
              // of its own as the ledger's phone rows are. One set of elements serves both widths: on a
              // phone the merchant's line holder steps aside, so each of the three takes a whole line, and
              // each may narrow below its longest word so a long bank reference wraps rather than run under the amount
              // The icon and the gap after it match the ledger row's, so the text lines up with the rows below it
              <div className="grid grid-cols-[1.5625rem_minmax(0,1fr)_max-content] items-start gap-x-2.5 py-2.5 min-[750px]:grid-cols-[1.625rem_minmax(0,1fr)_max-content] min-[750px]:items-center min-[750px]:gap-x-3">
                <span
                  data-testid="review-item-icon"
                  aria-hidden
                  className="pt-0.5 text-[1.35rem] leading-none min-[750px]:pt-0 min-[750px]:text-2xl"
                >
                  {icon}
                </span>
                <span className="flex min-w-0 flex-wrap gap-y-0.5">
                  <span
                    data-testid="review-item-heading"
                    className="order-2 min-w-0 basis-full break-words text-sm leading-[1.125rem] text-(--app-text-muted) min-[750px]:order-1 min-[750px]:text-[0.9375rem] min-[750px]:font-medium min-[750px]:leading-5 min-[750px]:text-(--app-text)"
                  >
                    {text.heading}
                  </span>
                  <span className="contents min-[750px]:order-2 min-[750px]:block min-[750px]:min-w-0 min-[750px]:basis-full min-[750px]:break-words min-[750px]:text-sm min-[750px]:leading-[1.125rem] min-[750px]:text-(--app-text-muted)">
                    <span
                      data-testid="review-item-name"
                      className="order-1 min-w-0 basis-full break-words text-[0.9375rem] font-medium leading-5 text-(--app-text) min-[750px]:font-normal min-[750px]:text-sm min-[750px]:leading-[1.125rem] min-[750px]:text-(--app-text-muted)"
                    >
                      {text.name}
                    </span>
                    <span
                      data-testid="review-item-details"
                      className="order-3 min-w-0 basis-full text-sm leading-[1.125rem] text-(--app-text-muted)"
                    >
                      {/* The dot holds to the merchant before it, where the two share a line */}
                      <span className="hidden min-[750px]:inline">&nbsp;· </span>
                      <DetailPhrases phrases={details} />
                    </span>
                  </span>
                </span>
                <span
                  data-testid="review-item-amount"
                  className="text-right font-financial text-[0.9375rem] font-semibold leading-5 tabular-nums min-[750px]:text-base"
                  style={{
                    color:
                      amount.sign > 0
                        ? mark === 'selected'
                          ? 'var(--app-positive-on-accent-tint)'
                          : 'var(--app-positive)'
                        : 'var(--app-text)',
                    textDecoration: amount.isStruckThrough ? 'line-through' : undefined,
                  }}
                >
                  {amount.text}
                </span>
              </div>
            )

            return (
              <motion.div
                key={item.id}
                ref={(row: HTMLDivElement | null) => registerRow(item.id, row)}
                role="listitem"

                // Focusable from a Needs review marker, so a screen reader moves to the item too, but
                // never a tab stop, since the row has one in its button
                tabIndex={-1}
                className="relative overflow-hidden focus:outline-none"
                initial={skipEnterAnimation ? false : collapsed}
                animate={{ height: 'auto', opacity: 1 }}
                variants={{
                  leave: (inView: ReadonlySet<string> | null) =>
                    inView === null || inView.has(item.id) ? leave : LEAVE_AT_ONCE,
                }}
                exit="leave"
                transition={enterTransition}
              >
                {/* The divider, the hover fill and the ring below it run from edge to edge, as the Upcoming
                    box's rows do, so the fill never reaches past the line above it. The row's text sits 12px
                    inside the edge */}
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-x-0 top-0 h-px"
                  style={{ background: 'var(--app-review-divider)' }}
                />

                {/* A ring rather than a fill, since the warning tint would take the muted line below
                    4.5:1 in the dark theme. It frames the row below the divider above it */}
                <span
                  data-testid="review-item-ring"
                  aria-hidden
                  className={`pointer-events-none absolute inset-x-0 bottom-0 top-px ${rowShape}`}
                  style={{
                    boxShadow: highlightedId === item.id ? 'inset 0 0 0 2px var(--app-warning-dot)' : 'none',
                    transition: prefersReducedMotion
                      ? undefined
                      : 'box-shadow var(--app-ease-duration) var(--app-ease-curve)',
                  }}
                />

                {/* Beside the row's button rather than inside it, since a checkbox can't sit inside
                    another button. Raised above it, so a press on the box lands on the box. Centred in a
                    rail as wide as the list's, so it lines up with the list's checkboxes */}
                {tick && (
                  <span
                    // The box takes a tap 12px past its own edges, 44px in all, since a tap beside it opens the item
                    className="absolute inset-y-0 left-0 z-10 flex items-center justify-center [&>button]:before:absolute [&>button]:before:-inset-[0.8125rem] [&>button]:before:content-['']"
                    style={{ width: TRANSACTION_CHECKBOX_RAIL_WIDTH }}
                    title={isSelectable ? undefined : (tick.readOnlyReasonFor?.(item.id) ?? describeTickLimit(true))}
                  >
                    <Checkbox
                      checked={mark === 'selected'}
                      disabled={!isSelectable}
                      label={`Select ${item.bank.description}, waiting for review`}
                      onChange={(event) => tick.onToggle(item.id, event.shiftKey)}
                    />
                  </span>
                )}
                <button
                  type="button"

                  // In selection mode the row's button takes the tick rather than opening the item. A
                  // shift-click runs even on a row past the limit, since the range it takes steps over that row
                  onClick={(event) => {
                    if (!rowTick) onOpenItem(item)
                    else if (isSelectable || event.shiftKey) rowTick.onToggle(item.id, event.shiftKey)
                  }}
                  onMouseEnter={rowTick ? () => rowTick.onPointerEnter(item.id) : undefined}
                  tabIndex={rowTick ? -1 : undefined}
                  className={`group relative block w-full px-3 text-left focus-visible:outline-none ${rowTick ? 'select-none' : ''}`}
                  style={PAST_THE_RAIL}
                >
                  {/* A ticked or picked row's fill takes the hover fill's shape */}
                  {selectionBackground && (
                    <span
                      aria-hidden
                      className={`pointer-events-none absolute inset-x-0 bottom-0 top-px ${rowShape}`}
                      style={{ background: selectionBackground }}
                    />
                  )}
                  {/* Fills on hover as a transaction row does, easing over the same time. The fill is the wash
                      made for a shaded surface, since the flat hover colour is the review block's own. Keyboard
                      focus keeps the ring in place of the fill, so the ring is measured against the block, as
                      the Accounts rows do. The hover variant also matches a focused button, so the fill is
                      cleared and the ring marked important to win over it */}
                  <span
                    aria-hidden
                    className={`pointer-events-none absolute inset-x-0 bottom-0 top-px transition-[background-color,box-shadow] motion-reduce:transition-none group-hover:bg-[var(--app-hover-on-surface-soft)] group-focus-visible:bg-transparent! group-focus-visible:ring-2! group-focus-visible:ring-inset group-focus-visible:ring-[var(--app-focus-ring)]! ${rowShape}`}
                  />
                  {content}
                </button>
              </motion.div>
            )
          })}
        </AnimatePresence>
      </motion.div>

      {expanded && hasMoreItems && (
        <>
          <div ref={loadMoreSentinelRef} aria-hidden style={{ height: 1 }} />
          {isLoadingMore && (
            <p role="status" className="px-3 py-2.5 text-center text-sm" style={{ color: 'var(--app-text-muted)' }}>
              Loading more items…
            </p>
          )}
        </>
      )}
      <span aria-hidden className={BANK_BOX_EDGE_CLASS} style={{ borderColor: 'var(--app-review-border)' }} />
    </section>
  )
}
