import { AnimatePresence, motion } from 'motion/react'
import { Plus, X } from 'lucide-react'
import Dropdown, { type DropdownOption } from '@/components/dropdown/Dropdown'
import { IconLabel } from '@/components/IconLabel'
import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'
import { HintButton } from '@/components/tooltips/HintButton'
import { EASE } from '@/components/transactions/transaction-modal/constants'
import { useTransactionModalIds } from '@/components/transactions/transaction-modal/ids'
import type { TransactionPartForm } from '@/components/transactions/transaction-modal/types'
import { amountInputToMinorUnits } from '@/components/transactions/transaction-modal/utils/money'
import { MAX_SPLIT_PARTS, MIN_SPLIT_PARTS } from '@/api/transactions'
import { useMoneyInput } from '@/hooks/useMoneyInput'
import { getSymbolInputStyle } from '@/utils/formatCurrency'
import { getMoneyPlaceholder } from '@/utils/moneyInput'

// Why a part's remove button is greyed out while the split holds the fewest parts it can
const KEEP_TWO_PARTS_REASON = `Your split needs at least ${MIN_SPLIT_PARTS} parts`

// Why Add part is greyed out at the most parts a split holds
const MAX_PARTS_REASON = `You can split a transaction into at most ${MAX_SPLIT_PARTS} parts`

type PartsBoxProps = {
  parts: TransactionPartForm[]

  // The categories a part can take, every category but the transfers
  categoryOptions: DropdownOption[]
  currencySymbol?: string
  currencyExponent: number

  // What keeps the parts from saving, shown once the user has tried to save or the parts are all filled in
  error?: string | false

  // What is left to split or how far the parts go over, written in the transaction's currency, or null
  // while the currency's decimal places are unknown
  remainderText: string | null

  // Whether the parts add up to more or less than the transaction, so every amount and the line at
  // the foot show in red while the user types, before any save
  isUnbalanced: boolean
  readOnly: boolean
  onPartChange: (key: string, change: Partial<TransactionPartForm>) => void
  onAddPart: () => void
  onRemovePart: (key: string) => void
  onRemoveSplit: () => void
  onCreateCategory: (key: string, name: string) => void
}

type PartRowProps = {
  part: TransactionPartForm
  position: number
  categoryOptions: DropdownOption[]
  currencySymbol?: string
  currencyExponent: number
  removeReason?: string

  // Set after a refused save, on the fields the user must change: a missing category, or every amount
  // while they don't add up
  isCategoryInvalid: boolean
  isAmountInvalid: boolean
  readOnly: boolean
  onPartChange: PartsBoxProps['onPartChange']
  onRemovePart: PartsBoxProps['onRemovePart']
  onCreateCategory: PartsBoxProps['onCreateCategory']
}

/** One part: its category, its amount and the button taking it away */
function PartRow({
  part,
  position,
  categoryOptions,
  currencySymbol,
  currencyExponent,
  removeReason,
  isCategoryInvalid,
  isAmountInvalid,
  readOnly,
  onPartChange,
  onRemovePart,
  onCreateCategory,
}: PartRowProps) {
  const ids = useTransactionModalIds()
  const amountInput = useMoneyInput({
    value: part.amount,
    exponent: currencyExponent,
    onChange: (amount) => onPartChange(part.key, { amount }),
  })
  const label = `Part ${position + 1}`

  return (
    <motion.li
      layout
      // On a phone the category takes the whole first line, so its name isn't cut short beside the amount
      className="grid grid-cols-[minmax(0,1fr)_2.75rem] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_7.5rem_2rem]"
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={{ duration: 0.18, ease: EASE }}
      data-testid={`split-part-${position}`}
    >
      <span id={`${ids.parts}-label-${part.key}`} className="sr-only">
        {`${label} category`}
      </span>
      <div className="col-span-2 min-w-0 sm:col-span-1">
        <Dropdown
          id={`${ids.parts}-category-${part.key}`}
          options={categoryOptions}
          value={part.category_id}
          onChange={(categoryId) => onPartChange(part.key, { category_id: categoryId })}
          labelledBy={`${ids.parts}-label-${part.key}`}
          placeholder="Select category…"
          searchable
          searchPlaceholder="Search categories…"
          onCreateNew={readOnly ? undefined : (name) => onCreateCategory(part.key, name)}
          createNewLabel={readOnly ? undefined : (query) => (query ? `Create category "${query}"` : 'Create category')}
          disabled={readOnly}
          hasError={isCategoryInvalid}
        />
      </div>
      <div className="relative">
        {currencySymbol && (
          <span
            className="app-input-prefix pointer-events-none absolute left-4 top-1/2 -translate-y-1/2"
            style={{ fontSize: '0.9375rem', lineHeight: 1 }}
            aria-hidden
          >
            {currencySymbol}
          </span>
        )}
        <input
          className={`app-input w-full disabled:cursor-not-allowed disabled:opacity-60 ${currencySymbol ? 'pl-8' : ''} ${isAmountInvalid ? 'app-input-error' : ''}`}
          aria-invalid={isAmountInvalid || undefined}
          style={getSymbolInputStyle(currencySymbol ?? '')}
          aria-label={`${label} amount`}
          placeholder={getMoneyPlaceholder(currencyExponent)}
          disabled={readOnly}
          {...amountInput}
        />
      </div>
      {!readOnly && (
        <DisabledReasonButton
          type="button"
          className="app-icon-button grid h-11 w-11 place-items-center rounded-lg sm:h-8 sm:w-8"
          aria-label={`Remove ${label.toLowerCase()}`}
          hint={`Remove ${label.toLowerCase()}`}
          disabledReason={removeReason}
          onClick={() => onRemovePart(part.key)}
        >
          <X size={16} aria-hidden />
        </DisabledReasonButton>
      )}
    </motion.li>
  )
}

/**
 * The parts a transaction is split into, in place of its own category and tags
 *
 * Each part takes a category and an amount, and the merchant chosen above. A part's own merchant, tags
 * and note are set in its own window from the list. The line at the foot says what is left to split
 */
export default function PartsBox({
  parts,
  categoryOptions,
  currencySymbol,
  currencyExponent,
  error,
  remainderText,
  isUnbalanced,
  readOnly,
  onPartChange,
  onAddPart,
  onRemovePart,
  onRemoveSplit,
  onCreateCategory,
}: PartsBoxProps) {
  const ids = useTransactionModalIds()
  const removeReason = parts.length <= MIN_SPLIT_PARTS ? KEEP_TWO_PARTS_REASON : undefined
  const footLine = error || remainderText

  // A refused save marks the fields it waits on: each part with no category first, then each amount
  // that is blank or zero. Parts that don't add up mark every amount as soon as they stop adding up,
  // since any of them can take the difference
  const isFootLineRed = Boolean(error) || isUnbalanced
  const isMissingCategory = parts.some((part) => !part.category_id)
  const isEmptyAmount = (part: TransactionPartForm) => !amountInputToMinorUnits(part.amount, currencyExponent)

  return (
    <div
      id={ids.parts}
      // A refused save brings focus here, so the parts' message is read out with the box
      tabIndex={-1}
      role="group"
      aria-label="Parts"
      aria-describedby={error ? ids.errors.parts : undefined}
      className="rounded-xl p-3"
      style={{ border: `1px solid ${error ? 'var(--app-negative)' : 'var(--app-border)'}` }}
    >
      {/* On a phone each part takes two lines, so the parts sit further apart than a part's own lines */}
      <ul className="grid gap-4 sm:gap-2">
        <AnimatePresence initial={false}>
          {parts.map((part, position) => (
            <PartRow
              key={part.key}
              part={part}
              position={position}
              categoryOptions={categoryOptions}
              currencySymbol={currencySymbol}
              currencyExponent={currencyExponent}
              removeReason={removeReason}
              isCategoryInvalid={Boolean(error) && !part.category_id}
              isAmountInvalid={
                isUnbalanced ||
                (Boolean(error) && !isMissingCategory && parts.length >= MIN_SPLIT_PARTS && isEmptyAmount(part))
              }
              readOnly={readOnly}
              onPartChange={onPartChange}
              onRemovePart={onRemovePart}
              onCreateCategory={onCreateCategory}
            />
          ))}
        </AnimatePresence>
      </ul>

      {/* The line and the links keep one layout whatever the line says, so the box holds its height as it changes */}
      <div className="mt-3 grid gap-2 sm:flex sm:items-center sm:justify-between sm:gap-4">
        <p
          id={ids.errors.parts}
          className="min-h-4 text-xs font-medium"
          style={{ color: isFootLineRed ? 'var(--app-negative)' : 'var(--app-text-muted)' }}
          aria-live="polite"
        >
          {footLine}
        </p>
        {!readOnly && (
          // On a phone the links take the line's two edges, under the fields' own edges
          <div className="flex shrink-0 items-center justify-between gap-4 sm:justify-start">
            <DisabledReasonButton
              type="button"
              // The line starts under the label, past the 13px plus and the gap that puts its drawing 8px from
              // the text
              className="app-phone-tap-area inline-flex items-center text-xs font-medium underline transition-control [--link-underline-start:19px]"
              style={{ color: 'var(--app-accent)' }}
              disabledReason={parts.length >= MAX_SPLIT_PARTS ? MAX_PARTS_REASON : undefined}
              onClick={onAddPart}
            >
              <IconLabel>
                <Plus size={13} aria-hidden />
                Add part
              </IconLabel>
            </DisabledReasonButton>
            <HintButton
              className="app-phone-tap-area text-xs font-medium underline transition-control"
              style={{ color: 'var(--app-text-muted)' }}
              hint="Undo the split, keeping part 1's category"
              onClick={onRemoveSplit}
            >
              Remove split
            </HintButton>
          </div>
        )}
      </div>
    </div>
  )
}
