import { useId, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import type { AccountsOverview } from '@/api/accounts'
import Dropdown from '@/components/dropdown/Dropdown'
import { FieldError } from '@/components/forms/FieldError'
import IconTooltip from '@/components/tooltips/IconTooltip'
import { useMoneyFormatters } from '@/hooks/useMoneyFormatters'
import {
  buildTargetOptions,
  describeManualType,
  rowField,
  type SetupNote,
  type SetupRow,
} from '@/pages/settings/components/bank-connections-section/account-setup/utils'
import { CONTENT_EASE_CURVE, QUICK_EASE_S } from '@/utils/widthEase'

/**
 * The table's columns once they sit side by side: the bank account and the user's account. The start
 * date, each bank's heading and every row share it. Narrower, each row stacks
 */
export const SETUP_COLUMNS_CLASS = 'gap-x-4 min-[750px]:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]'

// The word Manual and a row's warning icon come and go
const FADE = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: { duration: QUICK_EASE_S / 2, ease: CONTENT_EASE_CURVE },
}

type RowWarningProps = { label: string; level: SetupNote['level']; children: ReactNode }

/** The warning icon beside a bank account's details. Hovering, pressing or focusing it shows the reason */
function RowWarning({ label, level, children }: RowWarningProps) {
  return (
    // Centred by its box, the icon's drawing sits a fifth of a pixel below the middle of the capitals
    <span className="relative top-[-0.2px] flex">
      <IconTooltip label={label} level={level} widthClassName="w-max max-w-80" size={13} widensHitArea avoidsLoneWord>
        {children}
      </IconTooltip>
    </span>
  )
}

type AccountSetupRowProps = {
  row: SetupRow
  accountById: ReadonlyMap<string, AccountsOverview>

  /** The accounts the other rows go to */
  takenIds: ReadonlySet<string>

  /** What a refused press found wrong, by field */
  errors: Partial<Record<string, string>>
  disabled: boolean

  /** The id of the heading that names the dropdown together with the bank account */
  accountHeadingId: string
  onChange: (target: string) => void
}

/**
 * One bank account and what happens to it, chosen in one dropdown: linked to an account the user has, made
 * into a new one of a type, or skipped. A type bank sync doesn't take makes a manual account that starts from
 * the bank's balance, so the row says Manual beside that balance, with a warning icon giving the reason. A row
 * that starts skipped gives its reason there too, in a red icon when the bank account can't be linked and a
 * yellow one when the user can still choose
 */
export function AccountSetupRow({
  row,
  accountById,
  takenIds,
  errors,
  disabled,
  accountHeadingId,
  onChange,
}: AccountSetupRowProps) {
  const { formatCurrency } = useMoneyFormatters()
  const nameId = useId()
  const { bankAccount, target, note, newType, isManual } = row
  const targetField = rowField(bankAccount.external_id)
  const targetErrorId = `${targetField}-error`
  const noteId = `${targetField}-note`

  return (
    <div className={`grid items-start gap-y-2 py-3 min-[750px]:py-2 ${SETUP_COLUMNS_CLASS}`}>
      <div className="min-w-0 text-sm">
        {/* A bank often tells its accounts apart only by the digits a name ends in, so a long name wraps */}
        <p id={nameId} className="break-words font-medium" style={{ color: 'var(--app-text)' }}>
          {bankAccount.name}
        </p>
        <div className="flex items-center text-xs tabular-nums" style={{ color: 'var(--app-text-muted)' }}>
          <p className="truncate">
            {bankAccount.custom_currency
              ? 'Custom currency'
              : bankAccount.balance === null
                ? bankAccount.currency
                : `${bankAccount.currency} · ${formatCurrency(bankAccount.balance, bankAccount.currency)}`}
          </p>
          {/* The icon's drawing starts half a pixel inside its box, so 7.5px leaves 8px between it and the text */}
          <AnimatePresence initial={false} mode="wait">
            {isManual && newType ? (
              <motion.span key="manual" className="flex shrink-0 items-center gap-[7.5px]" {...FADE}>
                <span className="whitespace-pre"> · Manual</span>
                <RowWarning label="Why this account will be manual" level="important">
                  {describeManualType(newType)}
                </RowWarning>
              </motion.span>
            ) : (
              note && (
                <motion.span key="note" className="ml-[7.5px] flex shrink-0 items-center" {...FADE}>
                  <RowWarning label="Why this account is skipped" level={note.level}>
                    <span id={noteId}>{note.text}</span>
                  </RowWarning>
                </motion.span>
              )
            )}
          </AnimatePresence>
        </div>
      </div>
      <div className="min-w-0">
        <Dropdown
          id={targetField}
          labelledBy={`${accountHeadingId} ${nameId}`}
          describedBy={
            [errors[targetField] ? targetErrorId : undefined, note ? noteId : undefined].filter(Boolean).join(' ') ||
            undefined
          }
          options={buildTargetOptions(bankAccount, accountById, takenIds)}
          value={target}
          placeholder="Choose an account"
          size="compact"
          searchable
          clampToPanel
          hasError={Boolean(errors[targetField])}
          disabled={disabled || bankAccount.custom_currency}
          onChange={onChange}
        />
        <FieldError message={errors[targetField]} id={targetErrorId} align="left" collapse />
      </div>
    </div>
  )
}
