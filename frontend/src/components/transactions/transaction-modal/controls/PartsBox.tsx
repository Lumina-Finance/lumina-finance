import { AnimatePresence, motion } from 'motion/react'
import { Plus, X } from 'lucide-react'
import Dropdown, { type DropdownOption } from '@/components/dropdown/Dropdown'
import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'
import { HintButton } from '@/components/tooltips/HintButton'
import { EASE } from '@/components/transactions/transaction-modal/constants'
import { useTransactionModalIds } from '@/components/transactions/transaction-modal/ids'
import type { TransactionPartForm } from '@/components/transactions/transaction-modal/types'
import { MAX_SPLIT_PARTS, MIN_SPLIT_PARTS } from '@/api/transactions'
import { useMoneyInput } from '@/hooks/useMoneyInput'
import { getSymbolInputStyle } from '@/utils/formatCurrency'
import { getMoneyPlaceholder } from '@/utils/moneyInput'

// Why a part's remove button is greyed out while the split holds the fewest parts it can
const KEEP_TWO_PARTS_REASON = `A split keeps at least ${MIN_SPLIT_PARTS} parts. Use Remove split to undo it`

// Why Add part is greyed out at the most parts a split holds
const MAX_PARTS_REASON = `A split holds at most ${MAX_SPLIT_PARTS} parts`

interface PartsBoxProps {
  parts: TransactionPartForm[]

  // The categories a part can take, every category but the transfers
  categoryOptions: DropdownOption[]
  currencySymbol?: string
  currencyExponent: number

  // What keeps the parts from saving, shown once the user has tried to save or the parts are all filled in
  error?: string | false

  // What is left to split or how far the parts go over, written in the transaction's currency, or null
  // when they add up
  remainderText: string | null
  readOnly: boolean
  onPartChange: (key: string, change: Partial<TransactionPartForm>) => void
  onAddPart: () => void
  onRemovePart: (key: string) => void
  onRemoveSplit: () => void
  onCreateCategory: (name: string) => void
}

interface PartRowProps {
  part: TransactionPartForm
  position: number
  categoryOptions: DropdownOption[]
  currencySymbol?: string
  currencyExponent: number
  removeReason?: string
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
      className="grid grid-cols-[minmax(0,1fr)_7.5rem_2rem] items-center gap-2"
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={{ duration: 0.18, ease: EASE }}
      data-testid={`split-part-${position}`}
    >
      <span id={`${ids.parts}-label-${part.key}`} className="sr-only">
        {`${label} category`}
      </span>
      <Dropdown
        id={`${ids.parts}-category-${part.key}`}
        options={categoryOptions}
        value={part.category_id}
        onChange={(categoryId) => onPartChange(part.key, { category_id: categoryId })}
        labelledBy={`${ids.parts}-label-${part.key}`}
        placeholder="Select category..."
        searchable
        searchPlaceholder="Search categories..."
        onCreateNew={readOnly ? undefined : onCreateCategory}
        createNewLabel={readOnly ? undefined : (query) => (query ? `Create category "${query}"` : 'Create category')}
        disabled={readOnly}
      />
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
          className={`app-input w-full disabled:cursor-not-allowed disabled:opacity-60 ${currencySymbol ? 'pl-8' : ''}`}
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
          className="app-icon-button grid h-8 w-8 place-items-center rounded-lg"
          aria-label={`Remove ${label.toLowerCase()}`}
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
      <ul className="grid gap-2">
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
              readOnly={readOnly}
              onPartChange={onPartChange}
              onRemovePart={onRemovePart}
              onCreateCategory={onCreateCategory}
            />
          ))}
        </AnimatePresence>
      </ul>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <p
          id={ids.errors.parts}
          className="text-xs font-medium"
          style={{ color: error ? 'var(--app-negative)' : 'var(--app-text-muted)' }}
          aria-live="polite"
        >
          {footLine || 'The parts add up to the amount'}
        </p>
        {!readOnly && (
          <div className="flex items-center gap-4">
            <DisabledReasonButton
              type="button"
              className="inline-flex items-center gap-1 text-xs font-medium"
              style={{ color: 'var(--app-accent)' }}
              disabledReason={parts.length >= MAX_SPLIT_PARTS ? MAX_PARTS_REASON : undefined}
              onClick={onAddPart}
            >
              <Plus size={13} aria-hidden />
              Add part
            </DisabledReasonButton>
            <HintButton
              className="text-xs font-medium"
              style={{ color: 'var(--app-text-muted)' }}
              hint="Keep the transaction whole, in the first part's category"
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
