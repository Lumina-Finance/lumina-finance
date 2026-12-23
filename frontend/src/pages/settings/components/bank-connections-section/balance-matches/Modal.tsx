import { useId, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { Scale } from 'lucide-react'
import { useAccounts } from '@/api/accounts'
import { isAnsweredByApp } from '@/api/auth'
import { useConnectionBalanceMatches, useRecordConnectionBalanceMatches, type BankConnection } from '@/api/bank-sync'
import { Unfold } from '@/components/display/Unfold'
import Dropdown from '@/components/dropdown/Dropdown'
import LoadFailure from '@/components/errors/LoadFailure'
import { FieldError } from '@/components/forms/FieldError'
import LoadingRegion from '@/components/loading/Region'
import { ModalFormFooter } from '@/components/modal/FormFooter'
import { ModalTitledPanel } from '@/components/modal/TitledPanel'
import { useMoneyFormatters } from '@/hooks/useMoneyFormatters'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import { useRefusedSubmit } from '@/hooks/useRefusedSubmit'
import { useToast } from '@/hooks/useToast'
import {
  buildBalanceMatchRows,
  buildMatchesPayload,
  CHOOSE_SIGN_MESSAGE,
  findSignProblems,
  listMatchable,
  NOTHING_LEFT_TO_MATCH,
  signField,
  type BalanceMatchRow,
  type SignAnswer,
  type SignAnswers,
} from '@/pages/settings/components/bank-connections-section/balance-matches/utils'
import { connectionName, countNoun } from '@/utils/bankSync'
import { getSaveFailureMessage } from '@/utils/createFailure'
import { formatDateLabel } from '@/utils/date'

const NOT_SAVED_MESSAGE = 'Oops, something went wrong. No balances were matched. Please try again.'

// The server may have finished a save whose answer never came, and the list is read again either way
const UNANSWERED_MESSAGE =
  "Oops, something went wrong. Your balances may have been matched, so please check what's still listed before you try again."

const SIGN_OPTIONS = [
  { value: 'owed', label: 'What I owe' },
  { value: 'credit', label: 'A credit to me' },
]

// The account and its four amounts once they sit side by side. Narrower, each amount is a line of its own
const COLUMNS_CLASS = 'min-[750px]:grid-cols-[minmax(0,1.4fr)_repeat(4,minmax(0,1fr))]'

type AmountProps = { label: string; value: string; strong?: boolean }

/** One amount, as a labelled line on a phone and a right-aligned cell under its heading otherwise */
function Amount({ label, value, strong = false }: AmountProps) {
  return (
    <div className="flex items-baseline justify-between gap-3 min-[750px]:block min-[750px]:text-right">
      <dt className="text-xs min-[750px]:sr-only" style={{ color: 'var(--app-text-muted)' }}>
        {label}
      </dt>
      <dd
        className={`whitespace-nowrap font-financial text-sm tabular-nums ${strong ? 'font-semibold' : ''}`}
        style={{ color: 'var(--app-text)' }}
      >
        {value}
      </dd>
    </div>
  )
}

type BalanceMatchLineProps = {
  row: BalanceMatchRow
  name: string
  currency: string
  error: string | undefined
  disabled: boolean
  onAnswer: (answer: SignAnswer) => void
}

/**
 * One account: the bank's balance, its own now and once the waiting transactions are approved, and the
 * adjustment. A blocked account says why in place of one, and a card whose bank balance is positive asks what it means
 */
function BalanceMatchLine({ row, name, currency, error, disabled, onAnswer }: BalanceMatchLineProps) {
  const { formatCurrency, formatMovedCurrency } = useMoneyFormatters()
  const nameId = useId()
  const questionId = useId()
  const field = signField(row.accountId)
  const held = (amount: number | null) => (amount === null ? '–' : formatCurrency(amount, currency))

  return (
    <li className="py-3">
      <div className={`grid gap-x-3 gap-y-1 min-[750px]:items-baseline ${COLUMNS_CLASS}`}>
        {/* A name taken from the bank may differ from another only in its last digits, so a long one wraps */}
        <p id={nameId} className="min-w-0 break-words text-sm font-medium" style={{ color: 'var(--app-text)' }}>
          {name}
        </p>
        <dl className="contents">
          <Amount label="Bank balance" value={held(row.bankBalance)} />
          <Amount label="Balance now" value={held(row.ledgerBalance)} />
          <Amount label="Once approved" value={held(row.approvedBalance)} />
          <Amount
            label="Adjustment"
            value={row.amount === null ? '–' : formatMovedCurrency(row.amount, currency)}
            strong
          />
        </dl>
      </div>
      <AnimatePresence initial={false}>
        {row.blockedNote && (
          <Unfold key="blocked" flush>
            <p className="pt-1 text-xs" style={{ color: 'var(--app-text-muted)' }}>
              {row.blockedNote}
            </p>
          </Unfold>
        )}
        {row.needsSign && (
          <Unfold key="sign" flush clipsOnlyWhileChanging>
            <div className="pt-2 flex flex-col gap-1.5 sm:flex-row sm:items-start sm:gap-3">
              <p
                id={questionId}
                className="text-xs sm:flex sm:min-h-9 sm:items-center"
                style={{ color: 'var(--app-text-muted)' }}
              >
                The bank shows this card&apos;s balance as positive. What is it?
              </p>
              <div className="sm:w-52">
                <Dropdown
                  id={field}
                  labelledBy={`${nameId} ${questionId}`}
                  describedBy={error ? `${field}-error` : undefined}
                  options={SIGN_OPTIONS}
                  value={row.sign}
                  placeholder={CHOOSE_SIGN_MESSAGE}
                  size="compact"
                  clampToPanel
                  hasError={Boolean(error)}
                  disabled={disabled}
                  onChange={(value) => onAnswer(value as SignAnswer)}
                />
                <FieldError message={error} id={`${field}-error`} align="left" collapse />
              </div>
            </div>
          </Unfold>
        )}
      </AnimatePresence>
    </li>
  )
}

type BalanceMatchesModalProps = {
  open: boolean
  connection: BankConnection
  onClose: () => void
}

/**
 * Matches the balance of every account linked through a connection to its bank's, in one save. Each
 * adjustment lands the day before that account's import starts, and already counts the transactions still
 * waiting for approval, so approving them later brings the account to the bank's balance rather than past it
 *
 * An account that can't be matched yet stays listed with the reason and holds back only itself. Callers
 * remount it with a key for each opening
 */
export function BalanceMatchesModal({ open, connection, onClose }: BalanceMatchesModalProps) {
  const { showToast } = useToast()
  const readOnlyReason = useReadOnlyReason()
  const { data: matches, error: matchesError } = useConnectionBalanceMatches(open ? connection.id : null)
  const { data: accounts, error: accountsError } = useAccounts()
  const save = useRecordConnectionBalanceMatches()
  const [answers, setAnswers] = useState<SignAnswers>({})
  const [error, setError] = useState<string | null>(null)

  // The rows as they were sent, so a save doesn't empty the list from under the dialogue as it closes
  const [sentRows, setSentRows] = useState<BalanceMatchRow[] | null>(null)

  const ready = matches && accounts
  const loadError = matchesError ?? accountsError
  const accountById = new Map(accounts?.map((account) => [account.id, account]))

  // An account just deleted elsewhere can still be in the list until it is read again
  const listed = (matches ?? []).filter((match) => accountById.has(match.account_id))
  const rows = sentRows ?? buildBalanceMatchRows(listed, answers)
  const matchable = listMatchable(rows)
  const waits = matchable.some((row) => row.approvedBalance !== row.ledgerBalance)
  const dates = new Set(matchable.map((row) => row.adjustmentDate))
  const problems = findSignProblems(rows)
  const fields = Object.keys(problems)
  const refusal = useRefusedSubmit<string>(problems, fields, Object.fromEntries(fields.map((field) => [field, field])))

  const busy = sentRows !== null
  const isEmpty = Boolean(ready) && rows.length === 0
  const heldReason =
    readOnlyReason ??
    (!ready
      ? 'Still loading'
      : isEmpty
        ? NOTHING_LEFT_TO_MATCH
        : matchable.length === 0
          ? 'None of these can be matched yet.'
          : null)

  const confirm = () => {
    if (busy || heldReason || !refusal.guard()) return
    setError(null)
    setSentRows(rows)
    save.mutate(
      { connectionId: connection.id, matches: buildMatchesPayload(rows) },
      {
        onSuccess: () => {
          showToast({ status: 'success', text: `${countNoun(matchable.length, 'balance')} matched.` })
          onClose()
        },
        onError: (cause) => {
          setSentRows(null)
          setError(isAnsweredByApp(cause) ? getSaveFailureMessage(cause, NOT_SAVED_MESSAGE) : UNANSWERED_MESSAGE)
        },
      },
    )
  }

  return (
    <ModalTitledPanel
      open={open}
      onClose={onClose}
      titleId="balance-matches-title"
      title="Match balances"
      eyebrow={connectionName(connection)}
      RailIcon={Scale}
      railLabel="Balances"
      widthClassName="max-w-4xl"
      level="stacked"
      closeDisabled={busy}
      footer={
        <ModalFormFooter
          submitLabel={matchable.length > 0 ? `Match ${countNoun(matchable.length, 'balance')}` : 'Match balances'}
          fadesLabelChanges
          submitDisabled={busy}
          submitReason={busy ? null : heldReason}
          submitBlockedReason={refusal.blockedReason}
          submitWidthClassName="w-full sm:w-auto"
          error={error}
          holdsButtonWidth
          buttonsAtEdges
          level="stacked"
          onCancel={onClose}
          cancelLabel={isEmpty ? 'Close' : 'Not now'}
          onPrimary={confirm}
        />
      }
    >
      {loadError && !ready ? (
        <LoadFailure error={loadError} subject="Balances" />
      ) : (
        <LoadingRegion loading={!ready} label="Loading balances" animateLoadingHeight readsLayoutHeight>
          {!ready ? (
            <div className="min-h-32" />
          ) : isEmpty ? (
            <p className="py-6 text-center text-sm" style={{ color: 'var(--app-text-muted)' }}>
              {NOTHING_LEFT_TO_MATCH}
            </p>
          ) : (
            <div className="space-y-4 pb-2">
              <p className="text-sm" style={{ color: 'var(--app-text-muted)' }}>
                {dates.size === 1
                  ? `Adds a balance adjustment to each account on ${formatDateLabel([...dates][0])}, the day before its import starts.`
                  : 'Adds a balance adjustment to each account on the day before its import starts.'}
                {waits && " Each account reaches its bank's balance once you approve its waiting transactions."}
              </p>
              <div>
                <div
                  aria-hidden
                  className={`hidden gap-x-3 border-b pb-2 text-xs font-medium uppercase min-[750px]:grid ${COLUMNS_CLASS}`}
                  style={{ color: 'var(--app-text-muted)', borderColor: 'var(--app-border-strong)' }}
                >
                  <span>Account</span>
                  <span className="text-right">Bank balance</span>
                  <span className="text-right">Balance now</span>
                  <span className="text-right">Once approved</span>
                  <span className="text-right">Adjustment</span>
                </div>
                <ul className="divide-y divide-[var(--app-border)]">
                  {rows.map((row) => {
                    const account = accountById.get(row.accountId)
                    if (!account) return null
                    return (
                      <BalanceMatchLine
                        key={row.accountId}
                        row={row}
                        name={account.name}
                        currency={account.currency}
                        error={refusal.errors[signField(row.accountId)]}
                        disabled={busy}
                        onAnswer={(answer) => {
                          setError(null)
                          setAnswers((current) => ({ ...current, [row.accountId]: answer }))
                        }}
                      />
                    )
                  })}
                </ul>
              </div>
            </div>
          )}
        </LoadingRegion>
      )}
    </ModalTitledPanel>
  )
}
