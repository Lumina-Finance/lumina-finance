import { useEffect, useId, useMemo, useState } from 'react'
import { Landmark, TriangleAlert } from 'lucide-react'
import { useAccounts } from '@/api/accounts'
import { isAnsweredByApp } from '@/api/auth'
import {
  useAccountSetup,
  useBankConnections,
  useBankProviders,
  useSetUpAccounts,
  type AccountSetup,
  type BankConnection,
} from '@/api/bank-sync'
import { START_DATE_REQUIRED_MESSAGE } from '@/components/bank-link-flow/constants'
import { findBankSyncHoldReason } from '@/components/bank-link-flow/hold'
import { describeStartRefusal } from '@/components/bank-link-flow/startChoices'
import LoadFailure from '@/components/errors/LoadFailure'
import LoadingRegion from '@/components/loading/Region'
import { ModalFormFooter } from '@/components/modal/FormFooter'
import type { ModalLevel } from '@/components/modal/Shell'
import { ModalTitledPanel } from '@/components/modal/TitledPanel'
import { useAuth } from '@/hooks/useAuth'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import { useRefusedSubmit } from '@/hooks/useRefusedSubmit'
import { useToast } from '@/hooks/useToast'
import { SetupNotice } from '@/pages/settings/components/bank-connections-section/account-setup/Notice'
import {
  AccountSetupRow,
  SETUP_COLUMNS_CLASS,
} from '@/pages/settings/components/bank-connections-section/account-setup/Row'
import { SetupStartDate } from '@/pages/settings/components/bank-connections-section/account-setup/StartDate'
import {
  buildRows,
  buildSetupPayload,
  describeGap,
  describeLaterTransactions,
  describeOverlap,
  describeSetUp,
  describeStartAfterLatest,
  findRowProblems,
  findSetupHold,
  listChosenRows,
  listFields,
  START_DATE_FIELD,
  suggestAnswers,
  type SetupEdits,
  type SetupRow,
} from '@/pages/settings/components/bank-connections-section/account-setup/utils'
import { NOTHING_LEFT_TO_SET_UP } from '@/pages/settings/components/bank-connections-section/constants'
import { connectionName, countNoun, groupByInstitution, providerSiteName } from '@/utils/bankSync'
import { getSaveFailureMessage } from '@/utils/createFailure'

// How long typing has to pause before the notices follow the date. A date typed one part at a time passes
// through other real dates, and following each one would close and open the notices under the field
const START_DATE_SETTLE_MS = 500

// On a shorter screen, such as a phone on its side, the date and its notices would leave the rows no room, so
// they scroll with them
const PINS_START_DATE_QUERY = '(min-height: 600px)'

const NOT_SAVED_MESSAGE = 'Oops, something went wrong. No accounts were set up. Please try again.'

// The server may have finished a save whose answer never came. The table is read again, so the accounts
// it set up leave the list
const UNANSWERED_MESSAGE =
  "Oops, something went wrong. Your accounts may have been set up, so please check what's still listed before you try again."

type AccountSetupModalProps = {
  open: boolean
  connection: BankConnection

  /** Stacked when opened from the connection's own modal */
  level?: ModalLevel
  onClose: () => void
  onExitComplete?: () => void
}

/**
 * Sets up accounts for every bank account on a connection that no account follows yet, in one save. Each
 * row starts linked to the account whose name fits, as a new account, or skipped, and the user checks them
 * under their institutions, picks one day the imports start from and confirms once. That day and its notices stay
 * in view above the accounts. Nothing is saved until
 * then, and the save is all or nothing. One notice names each account that already has transactions on
 * or after that day and so imports only later ones. Another names each account the day leaves with
 * missing days after its latest transaction
 *
 * Skipping closes it with the connection kept, and it opens again from the connection at any time with
 * whatever is left. A listing that finishes while it is open brings its bank accounts in and leaves the
 * answers already given alone. Callers remount it with a key for each opening
 */
export function AccountSetupModal({
  open,
  connection,
  level = 'page',
  onClose,
  onExitComplete,
}: AccountSetupModalProps) {
  const { user } = useAuth()
  const { showToast } = useToast()
  const readOnlyReason = useReadOnlyReason()
  const pinsStartDate = useMediaQuery(PINS_START_DATE_QUERY)
  const { data: setup, error: setupError } = useAccountSetup(open ? connection.id : null)
  const { data: accounts, error: accountsError } = useAccounts()
  const { data: connections, error: connectionsError } = useBankConnections()
  const { data: providers, error: providersError } = useBankProviders()
  const save = useSetUpAccounts()

  const [edits, setEdits] = useState<SetupEdits>({})

  // Null follows today, the last day an import may start on
  const [chosenStart, setChosenStart] = useState<string | null>(null)

  // The notices read the chosen day from here, once typing has paused
  const [settledStart, setSettledStart] = useState<string | null>(null)
  useEffect(() => {
    const timeoutId = window.setTimeout(() => setSettledStart(chosenStart), START_DATE_SETTLE_MS)
    return () => window.clearTimeout(timeoutId)
  }, [chosenStart])

  const [error, setError] = useState<string | null>(null)

  // The rows as they were sent, and the list their notices read. A save that succeeds reads the list
  // again before the dialogue closes, and the rows it set up would otherwise vanish from under it
  const [sent, setSent] = useState<{ rows: SetupRow[]; setup: AccountSetup } | null>(null)

  const accountHeadingId = useId()
  const groupId = useId()

  const provider = providers?.providers.find((entry) => entry.id === connection.provider)
  const accountById = useMemo(() => new Map(accounts?.map((account) => [account.id, account])), [accounts])
  const ready = setup && accounts && connections && providers && user
  const loadError = setupError ?? accountsError ?? connectionsError ?? providersError

  const liveRows = useMemo(() => {
    if (!setup || !accounts || !connections || !providers || !user) return []
    const linkableTypes = providers.linkable_account_types
    const suggestions = suggestAnswers(setup.bank_accounts, {
      userId: user.id,
      accounts,
      connections,
      provider,
      linkableTypes,
    })
    return buildRows(setup.bank_accounts, suggestions, edits, linkableTypes)
  }, [setup, accounts, connections, providers, provider, user, edits])
  const rows = sent?.rows ?? liveRows
  const chosen = listChosenRows(rows)
  const takenIds = new Set(chosen.map((row) => row.target))

  const startDate = chosenStart ?? setup?.latest_start_date ?? ''
  const startRefusal = (iso: string) =>
    setup
      ? describeStartRefusal(
          { earliest_allowed: setup.earliest_start_date, latest_allowed: setup.latest_start_date },
          iso,
        )
      : null

  const fields = listFields(rows)
  const refusal = useRefusedSubmit<string>(
    {
      [START_DATE_FIELD]: startDate ? (startRefusal(startDate) ?? undefined) : START_DATE_REQUIRED_MESSAGE,
      ...findRowProblems(rows),
    },
    fields,
    Object.fromEntries(fields.map((field) => [field, field])),
  )

  const busy = sent !== null
  const isEmpty = Boolean(ready) && rows.length === 0
  const heldReason =
    readOnlyReason ??
    findBankSyncHoldReason(providers) ??
    (!ready ? 'Still loading' : isEmpty ? NOTHING_LEFT_TO_SET_UP : findSetupHold(rows, provider))
  const facts = sent?.setup ?? setup
  const noticeStart = settledStart ?? setup?.latest_start_date ?? ''
  const afterLatest = facts ? describeStartAfterLatest(rows, facts, noticeStart, accountById) : null
  const overlap = facts ? describeOverlap(rows, facts, accountById) : null
  const gap = facts ? describeGap(rows, facts, noticeStart, accountById) : null
  const later = facts ? describeLaterTransactions(rows, facts.accounts_with_later_transactions, accountById) : null

  const changeRow = (externalId: string, target: string) => {
    setError(null)
    setEdits((current) => ({ ...current, [externalId]: target }))
  }

  const confirm = () => {
    if (!setup || busy || heldReason || !refusal.guard()) return
    setError(null)
    setSent({ rows, setup })
    save.mutate(
      { connectionId: connection.id, start_date: startDate, accounts: buildSetupPayload(rows) },
      {
        onSuccess: () => {
          showToast({ status: 'success', text: describeSetUp(rows) })
          onClose()
        },
        onError: (cause) => {
          setSent(null)
          setError(isAnsweredByApp(cause) ? getSaveFailureMessage(cause, NOT_SAVED_MESSAGE) : UNANSWERED_MESSAGE)
        },
      },
    )
  }

  const emptyMessage = setup?.discovery_pending
    ? 'Listing the bank accounts…'
    : setup?.discovered === false || connection.accounts.length === 0
      ? `${providerSiteName(connection)} returned no bank accounts for this connection.`
      : NOTHING_LEFT_TO_SET_UP

  const startDateBlock = (
    <SetupStartDate
      value={startDate}
      error={refusal.errors[START_DATE_FIELD]}
      disabled={busy}
      pinned={pinsStartDate}
      describeRefusal={startRefusal}
      onChange={(value) => {
        setError(null)
        setChosenStart(value)
      }}
      onBlur={() => refusal.touch(START_DATE_FIELD)}
    >
      <SetupNotice text={afterLatest} />
      <SetupNotice text={overlap} tone="review" icon={TriangleAlert} />
      <SetupNotice text={gap} tone="review" icon={TriangleAlert} />
      <SetupNotice text={later} tone="review" icon={TriangleAlert} />
    </SetupStartDate>
  )

  return (
    <ModalTitledPanel
      open={open}
      onClose={onClose}
      onExitComplete={onExitComplete}
      titleId="account-setup-title"
      title="Set up accounts"
      eyebrow={connectionName(connection)}
      RailIcon={Landmark}
      railLabel="Bank"
      widthClassName="max-w-3xl"
      level={level}
      closeDisabled={busy}
      pinned={pinsStartDate && ready && !isEmpty && startDateBlock}
      footer={
        <ModalFormFooter
          submitLabel={chosen.length > 0 ? `Set up ${countNoun(chosen.length, 'account')}` : 'Set up accounts'}
          fadesLabelChanges
          submitDisabled={busy}
          submitReason={busy ? null : heldReason}
          submitBlockedReason={refusal.blockedReason}
          submitWidthClassName="w-full sm:w-auto"
          error={error}
          holdsButtonWidth
          buttonsAtEdges
          level={level}
          onCancel={onClose}
          cancelLabel={isEmpty && !setup?.discovery_pending ? 'Close' : 'Skip for now'}
          onPrimary={confirm}
        />
      }
    >
      {loadError && !ready ? (
        <LoadFailure error={loadError} subject="Bank accounts" />
      ) : (
        <LoadingRegion loading={!ready} label="Loading bank accounts" animateLoadingHeight readsLayoutHeight>
          {!ready ? (
            <div className="min-h-32" />
          ) : isEmpty ? (
            <p
              className="py-6 text-center text-sm"
              role={setup.discovery_pending ? 'status' : undefined}
              style={{ color: 'var(--app-text-muted)' }}
            >
              {emptyMessage}
            </p>
          ) : (
            <div className="space-y-5 pb-2">
              {!pinsStartDate && startDateBlock}
              <p className="text-sm" style={{ color: 'var(--app-text-muted)' }}>
                Please check each match and account type. The type can&apos;t be changed later.
              </p>
              <div className="space-y-5">
                {groupByInstitution(
                  rows.map((row) => ({ ...row, institution_name: row.bankAccount.institution_name })),
                ).map((group, index) => (
                  <section key={group.institution} aria-labelledby={`${groupId}-${index}`}>
                    <div
                      className={`mb-1.5 grid items-center border-b pb-2 ${index === 0 ? SETUP_COLUMNS_CLASS : ''}`}
                      style={{ borderColor: 'var(--app-border)' }}
                    >
                      <div
                        className="flex min-w-0 items-center gap-2 text-base font-medium"
                        style={{ color: 'var(--app-text)' }}
                      >
                        <Landmark className="h-4 w-4 shrink-0" style={{ color: 'var(--app-accent)' }} aria-hidden />
                        <h3 id={`${groupId}-${index}`} className="min-w-0 truncate">
                          {group.institution}
                        </h3>
                      </div>
                      {/* The first bank's line titles the column for every bank below. Stacked rows need no title,
                          and the hidden one still names each dropdown */}
                      {index === 0 && (
                        <span
                          id={accountHeadingId}
                          className="hidden text-xs min-[750px]:block"
                          style={{ color: 'var(--app-text-muted)' }}
                        >
                          Your account
                        </span>
                      )}
                    </div>
                    <ul>
                      {group.accounts.map((row) => {
                        const externalId = row.bankAccount.external_id
                        return (
                          <li key={externalId}>
                            <AccountSetupRow
                              row={row}
                              accountById={accountById}
                              takenIds={new Set([...takenIds].filter((id) => id !== row.target))}
                              errors={refusal.errors}
                              disabled={busy}
                              accountHeadingId={accountHeadingId}
                              onChange={(target) => changeRow(externalId, target)}
                            />
                          </li>
                        )
                      })}
                    </ul>
                  </section>
                ))}
              </div>
            </div>
          )}
        </LoadingRegion>
      )}
    </ModalTitledPanel>
  )
}
