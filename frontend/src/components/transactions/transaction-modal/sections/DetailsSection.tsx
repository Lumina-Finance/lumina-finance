import { useContext, useRef, type FocusEvent, type KeyboardEvent } from 'react'
import type { ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import CreateModalFieldLabelRow from '@/components/create-modal/FieldLabelRow'
import CreateModalSectionFrame from '@/components/create-modal/SectionFrame'
import DateField from '@/components/date-field/DateField'
import Dropdown, { type DropdownOption } from '@/components/dropdown/Dropdown'
import IconTooltip from '@/components/tooltips/IconTooltip'
import { useTransactionModalIds } from '@/components/transactions/transaction-modal/ids'
import { DateStepHighlightContext } from '@/components/transactions/transaction-modal/controls/dateStepHighlight'
import ShortcutHint from '@/components/transactions/transaction-modal/controls/ShortcutHint'
import ShortcutHints from '@/components/transactions/transaction-modal/controls/ShortcutHints'
import { toShortcutKeyEvent } from '@/components/transactions/transaction-modal/hooks/useShortcuts'
import { DETAILS_LINE_TRANSITION } from '@/components/transactions/transaction-modal/constants'
import PartsBox from '@/components/transactions/transaction-modal/controls/PartsBox'
import RevealRow from '@/components/transactions/transaction-modal/sections/RevealRow'
import type { TransactionPartForm } from '@/components/transactions/transaction-modal/types'
import {
  COLLAPSIBLE_SECTION_EASE,
  COLLAPSIBLE_SECTION_TRANSITION_SECONDS,
} from '@/components/collapsible-section/motion'
import {
  getAriaFieldShortcut,
  getDateKeyAction,
  readIsMac,
} from '@/components/transactions/transaction-modal/utils/shortcuts'
import { useAuth } from '@/hooks/useAuth'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { useMoneyInput } from '@/hooks/useMoneyInput'
import { getTodayYmd } from '@/utils/date'
import { getSymbolInputStyle } from '@/utils/formatCurrency'
import { getMoneyPlaceholder } from '@/utils/moneyInput'
import {
  CURRENCY_AMOUNT_NOTICE,
  CURRENCY_AMOUNT_UNKNOWN,
  CURRENCY_LIST_LOADING,
  CURRENCY_LIST_NOTICE,
  type CurrencyListState,
} from '@/utils/currencyStatus'

// The Date, Currency and Amount columns once they sit side by side. Each column but the last holds the space after
// it, so a split's closed Currency column leaves Date and Amount one gap apart
const DETAILS_ROW_COLUMNS = 'sm:grid-cols-[11.75rem_9.25rem_minmax(0,1fr)]'
const SPLIT_DETAILS_ROW_COLUMNS = 'sm:grid-cols-[11.75rem_0rem_minmax(0,1fr)]'

// Where the row's `sm:` columns take over from the fields stacked one under another. In rem as Tailwind writes
// `sm`, so both agree whatever the browser's default text size
const DETAILS_ROW_SIDE_BY_SIDE_QUERY = '(min-width: 40rem)'

/** What the parts box under the date and amount needs */
export type SplitFieldProps = {
  parts: TransactionPartForm[] | null
  partCategoryOptions: DropdownOption[]
  currencySymbol?: string
  currencyExponent: number
  error?: string | false
  remainderText: string | null
  isUnbalanced: boolean
  onPartChange: (key: string, change: Partial<TransactionPartForm>) => void
  onAddPart: () => void
  onRemovePart: (key: string) => void
  onRemoveSplit: () => void
  onCreateCategory: (key: string, name: string) => void

  // Told once the parts box has opened, since on a short screen it opens below the fold
  onShown: (box: HTMLElement | null) => void
}

type TransactionDetailsSectionProps = {
  date: string
  dateError?: string | false

  // Why the date falls on days a linked account's bank supplies. It names the provider and a date,
  // too long for the width of Date alone, so it goes under the date on a phone and under the whole
  // row once the fields sit side by side, keeping Date, Currency and Amount level
  suppliedDaysError: string | null

  // Days the calendar refuses, the same days the message above refuses typed in
  isDateDisabled?: (iso: string) => boolean
  getDateDisabledReason?: (iso: string) => string | null
  currencyOptions: DropdownOption[]
  currencyValue: string
  currencyPlaceholder: string
  selectedCurrencySymbol: string
  amount: string
  amountError?: string | false

  // Whether the amount is locked, decided by the modal from the transaction's own currency rather
  // than recomputed here, so the field the form treats as locked is the field the user sees disabled
  isAmountLocked: boolean

  // Holds the date and the amount of a split part. Both come from its split transaction
  isPartLocked?: boolean

  // Whether the modal opens on the amount rather than its first field, for an amount the user must enter
  startsOnAmount?: boolean

  // Which of the reasons the amount is locked for, since a list still arriving is worth waiting
  // out, one that failed is worth a reload, and one that simply does not carry the currency is
  // neither. The lock itself is decided above rather than read off this
  currencyState: CurrencyListState
  currencyExponent: number
  notes: string
  notesError?: string | false
  readOnly: boolean
  onDateChange: (value: string) => void
  onDateBlur: () => void
  onAmountChange: (value: string, typed?: string) => void
  onAmountBlur: () => void
  onNotesChange: (value: string) => void
  onNotesBlur: () => void

  // The bank's value under the date and the amount of a bank-imported transaction, each in its own
  // column, so a caption under one leaves the other field where it was
  dateCaption?: ReactNode
  amountCaption?: ReactNode

  // A note on the amount, read with its field: why a bank item's amount starts empty, or what holds a split
  // part's amount
  amountNote?: string | null

  // Sets the note across the whole row, for a note that names the date and account as well as the amount, so it
  // doesn't wrap down the narrow amount column
  amountNoteSpansRow?: boolean

  /**
   * The transaction's split, absent in a part's own window, where the form can't split. While its parts
   * are set, the parts box sits under the date and amount, and Currency leaves the row, since the
   * account decides it and every part shows its symbol
   */
  split?: SplitFieldProps
}

/**
 * Renders date, currency, amount, and notes controls for the transaction form, and a split's parts
 */
export default function TransactionDetailsSection({
  date,
  dateError,
  suppliedDaysError,
  isDateDisabled,
  getDateDisabledReason,
  currencyOptions,
  currencyValue,
  currencyPlaceholder,
  selectedCurrencySymbol,
  amount,
  amountError,
  isAmountLocked,
  isPartLocked = false,
  startsOnAmount = false,
  currencyState,
  currencyExponent,
  notes,
  notesError,
  readOnly,
  onDateChange,
  onDateBlur,
  onAmountChange,
  onAmountBlur,
  onNotesChange,
  onNotesBlur,
  dateCaption,
  amountCaption,
  amountNote = null,
  amountNoteSpansRow = false,
  split,
}: TransactionDetailsSectionProps) {
  const parts = split?.parts ?? null
  const ids = useTransactionModalIds()
  const amountNoteId = `${ids.amount}-note`
  const amountDescribedBy = [amountError && ids.errors.amount, amountNote && amountNoteId].filter(Boolean).join(' ')
  const stepHighlight = useContext(DateStepHighlightContext)
  const { user } = useAuth()
  const prefersReducedMotion = useReducedMotion()
  // Currency clips only while it moves, so at rest its focus ring draws past its edges. Side by side it fades out
  // at its column's full width before the column closes, and fades in once the column has opened, so a column
  // part closed never cuts it beside Amount. Stacked on a phone it closes upwards as it fades
  const isRowSideBySide = useMediaQuery(DETAILS_ROW_SIDE_BY_SIDE_QUERY)
  const currencySeconds = prefersReducedMotion ? 0 : COLLAPSIBLE_SECTION_TRANSITION_SECONDS
  const currencyEase = { duration: currencySeconds, ease: COLLAPSIBLE_SECTION_EASE }
  const currencyHidden = isRowSideBySide
    ? ({ opacity: 0, overflow: 'hidden' } as const)
    : ({ height: 0, opacity: 0, overflow: 'hidden' } as const)
  const currencyShown = {
    height: 'auto',
    opacity: 1,
    transitionEnd: { overflow: 'visible' },
    transition: isRowSideBySide ? { opacity: { ...currencyEase, delay: currencySeconds } } : currencyEase,
  } as const
  // The column waits for Currency to fade before it closes, and opens at once for Currency to fade into
  const columnDelaySeconds = parts ? currencySeconds : 0
  const amountInput = useMoneyInput({
    value: amount,
    exponent: currencyExponent,
    onChange: onAmountChange,
    onBlur: onAmountBlur,
  })

  // Set once a digit or an erase has edited the date since focus came into the field. From then on a `t`
  // is no longer a jump to today
  const editedDateRef = useRef(false)

  const handleDateKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Only the segments, since the calendar popover opens over the field and its keys are its own
    if (readOnly || !(event.target instanceof HTMLInputElement)) return

    if (/^\d$/.test(event.key) || event.key === 'Backspace') {
      editedDateRef.current = true
      return
    }

    const action = getDateKeyAction(toShortcutKeyEvent(event, readIsMac()), editedDateRef.current)
    // The brackets step from any field and are taken by the dialogue's shortcuts, so only `t` is the date field's own
    if (action?.kind !== 'today') return

    // Taken here so the segment under the key never sees it
    event.preventDefault()
    event.stopPropagation()
    onDateChange(getTodayYmd(user?.tz))
  }

  const handleDateFocus = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget)) editedDateRef.current = false
  }

  return (
    <CreateModalSectionFrame step="03" title="Details">
      {/* The parts box shares a wrapper with the row, so the space above it opens and closes with it */}
      <div>
        {/* The rows carry their own spacing rather than a row gap, since the grid would hold one open for the
          message from its first frame. Stacked on a phone, Currency and Amount keep the space above them. When a
          split takes Currency away, its column eases shut once the field has faded, so Amount slides over to Date */}
        <div
          className={`grid ${parts ? SPLIT_DETAILS_ROW_COLUMNS : DETAILS_ROW_COLUMNS}`}
          style={{
            transition: prefersReducedMotion
              ? undefined
              : `grid-template-columns ${COLLAPSIBLE_SECTION_TRANSITION_SECONDS}s cubic-bezier(${COLLAPSIBLE_SECTION_EASE.join(',')}) ${columnDelaySeconds}s`,
          }}
        >
          <div className="sm:pr-3">
            <CreateModalFieldLabelRow
              htmlFor={ids.date}
              label="Date"
              accessory={
                !readOnly && (
                  <ShortcutHints>
                    <ShortcutHint field="date" />
                  </ShortcutHints>
                )
              }
              error={dateError}
              errorId={ids.errors.date}
              errorUnderField
            >
              <div onKeyDownCapture={handleDateKeyDown} onFocusCapture={handleDateFocus}>
                <DateField
                  id={ids.date}
                  ariaLabel="Date"
                  keyShortcuts={getAriaFieldShortcut('date')}
                  value={date}
                  error={!!dateError || !!suppliedDaysError}
                  describedById={suppliedDaysError ? ids.suppliedDaysError : ids.errors.date}
                  disabled={readOnly || isPartLocked}
                  stepHighlight={stepHighlight}
                  onChange={onDateChange}
                  onBlur={onDateBlur}
                  isDateDisabled={isDateDisabled}
                  getDateDisabledReason={getDateDisabledReason}
                />
              </div>
            </CreateModalFieldLabelRow>
            {dateCaption}
          </div>
          <AnimatePresence initial={false}>
            {suppliedDaysError && (
              // Its space above sits inside the collapsing element, so it opens and closes with the text
              <motion.p
                key="supplied-days-error"
                id={ids.suppliedDaysError}
                role="alert"
                className="overflow-hidden text-xs font-medium leading-5 sm:order-last sm:col-span-3"
                style={{ color: 'var(--app-negative)' }}
                initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
                transition={DETAILS_LINE_TRANSITION}
              >
                <span className="block pt-3">{suppliedDaysError}</span>
              </motion.p>
            )}
          </AnimatePresence>
          <AnimatePresence initial={false}>
            {!parts && (
              // Its cell clips it to its column while it moves, so it never shows under Amount
              <motion.div
                key="currency"
                className="min-w-0"
                initial={currencyHidden}
                animate={currencyShown}
                exit={{ ...currencyHidden, transition: currencyEase }}
              >
                <div className="pt-3 sm:w-[8.5rem] sm:pt-0">
                  <div className="mb-1.5 flex items-center gap-2">
                    <label htmlFor={ids.currency} className="app-label block text-[0.9375rem] leading-5">
                      Currency
                    </label>
                    {currencyState === 'loading' && (
                      <IconTooltip label="Loading currencies" modalFieldTabStop>
                        {CURRENCY_LIST_LOADING}
                      </IconTooltip>
                    )}
                    {currencyState === 'unavailable' && (
                      <IconTooltip label="Currency list unavailable" level="important" modalFieldTabStop>
                        {CURRENCY_LIST_NOTICE}
                      </IconTooltip>
                    )}
                  </div>
                  <Dropdown
                    id={ids.currency}
                    options={currencyOptions}
                    value={currencyValue}
                    onChange={() => undefined}
                    placeholder={currencyPlaceholder}
                    searchable
                    searchPlaceholder="Search currencies…"
                    disabled
                    disabledReason="Locked to the selected account's currency"
                  />
                </div>
              </motion.div>
            )}
          </AnimatePresence>
          {/* Held to the last column, so it stays there once Currency has gone from the one before it */}
          <div className="mt-3 sm:col-start-3 sm:mt-0">
            <CreateModalFieldLabelRow
              htmlFor={ids.amount}
              label={
                isAmountLocked ? (
                  <span className="inline-flex items-center gap-2">
                    Amount
                    {currencyState === 'loading' ? (
                      <IconTooltip label="Loading currencies" modalFieldTabStop>
                        {CURRENCY_LIST_LOADING}
                      </IconTooltip>
                    ) : (
                      <IconTooltip label="Amount unavailable" level="important" modalFieldTabStop>
                        {currencyState === 'unavailable' ? CURRENCY_AMOUNT_NOTICE : CURRENCY_AMOUNT_UNKNOWN}
                      </IconTooltip>
                    )}
                  </span>
                ) : (
                  'Amount'
                )
              }
              accessory={
                !readOnly &&
                !isAmountLocked && (
                  <ShortcutHints>
                    <ShortcutHint field="amount" />
                  </ShortcutHints>
                )
              }
              error={amountError}
              errorId={ids.errors.amount}
            >
              <div className="relative">
                {selectedCurrencySymbol && (
                  <span
                    className="app-input-prefix pointer-events-none absolute left-4 top-1/2 -translate-y-1/2"
                    style={{
                      fontSize: '0.9375rem',
                      lineHeight: 1,
                    }}
                    aria-hidden
                  >
                    {selectedCurrencySymbol}
                  </span>
                )}
                <input
                  id={ids.amount}
                  className={`app-input w-full disabled:cursor-not-allowed disabled:opacity-60 ${selectedCurrencySymbol ? 'pl-8' : ''} ${amountError ? 'app-input-error' : ''}`}
                  style={getSymbolInputStyle(selectedCurrencySymbol)}
                  aria-keyshortcuts={getAriaFieldShortcut('amount')}
                  aria-invalid={amountError ? true : undefined}
                  aria-describedby={amountDescribedBy || undefined}
                  placeholder={isAmountLocked ? undefined : getMoneyPlaceholder(currencyExponent)}
                  disabled={readOnly || isAmountLocked || isPartLocked}
                  data-modal-initial-focus={startsOnAmount || undefined}
                  {...amountInput}
                />
              </div>
            </CreateModalFieldLabelRow>
            {amountNote && !amountNoteSpansRow && (
              <p id={amountNoteId} className="py-0.5 text-xs leading-4" style={{ color: 'var(--app-text-muted)' }}>
                {amountNote}
              </p>
            )}
            {amountCaption}
          </div>
          {amountNote && amountNoteSpansRow && (
            <p
              id={amountNoteId}
              className="py-0.5 text-xs leading-4 sm:col-span-3"
              style={{ color: 'var(--app-text-muted)' }}
            >
              {amountNote}
            </p>
          )}
        </div>
        <AnimatePresence initial={false}>
          {split?.parts && (
            <RevealRow key="parts" spacingClassName="pt-3" onShown={split.onShown}>
              <CreateModalFieldLabelRow label="Parts" error={split.error} errorId={undefined}>
                <PartsBox
                  parts={split.parts}
                  categoryOptions={split.partCategoryOptions}
                  currencySymbol={split.currencySymbol}
                  currencyExponent={split.currencyExponent}
                  error={split.error}
                  remainderText={split.remainderText}
                  isUnbalanced={split.isUnbalanced}
                  readOnly={readOnly}
                  onPartChange={split.onPartChange}
                  onAddPart={split.onAddPart}
                  onRemovePart={split.onRemovePart}
                  onRemoveSplit={split.onRemoveSplit}
                  onCreateCategory={split.onCreateCategory}
                />
              </CreateModalFieldLabelRow>
            </RevealRow>
          )}
        </AnimatePresence>
      </div>

      <div>
        <CreateModalFieldLabelRow
          htmlFor={ids.notes}
          label="Notes"
          accessory={
            !readOnly && (
              <ShortcutHints>
                <ShortcutHint field="notes" />
              </ShortcutHints>
            )
          }
          error={notesError}
          errorId={ids.errors.notes}
        >
          <input
            id={ids.notes}
            type="text"
            aria-keyshortcuts={getAriaFieldShortcut('notes')}
            aria-invalid={notesError ? true : undefined}
            aria-describedby={notesError ? ids.errors.notes : undefined}
            className={`app-input disabled:cursor-not-allowed disabled:opacity-60 ${notesError ? 'app-input-error' : ''}`}
            placeholder="Optional"
            value={notes}
            disabled={readOnly}
            onChange={(event) => onNotesChange(event.target.value)}
            onBlur={onNotesBlur}
          />
        </CreateModalFieldLabelRow>
      </div>
    </CreateModalSectionFrame>
  )
}
