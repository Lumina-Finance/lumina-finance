import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useReducedMotion } from 'motion/react'
import { useDeleteAccount, useUpdateAccount, type Account } from '@/api/accounts'
import { useCurrencies } from '@/api/currency'
import { FormError } from '@/components/forms/FormError'
import { useCurrencyListState } from '@/hooks/useCurrencyListState'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import { useRefusedSubmit } from '@/hooks/useRefusedSubmit'
import { useRestoreOnceWhenReady } from '@/hooks/useRestoreOnceWhenReady'
import type { Institution } from '@/api/institutions'
import { useInstitutionModal } from '@/hooks/useInstitutionModal'
import { useTaxAdvantagedCategories } from '@/api/tax-advantaged-categories'
import InstitutionModal from '@/components/reference-modals/InstitutionModal'
import type { DropdownOption } from '@/components/dropdown/Dropdown'
import { MODAL_BODY_CLASS_NAME } from '@/components/modal/inset'
import { ModalShell } from '@/components/modal/Shell'
import { ReadOnlyReasonPill } from '@/components/tooltips/ReadOnlyReasonPill'
import { getAccountFigure, isValueAccount } from '@/utils/accountValue'
import { DEFAULT_MINOR_UNIT_EXPONENT, findCurrencyExponent, fromMinorUnits } from '@/utils/moneyInput'
import { formatCurrencySymbol } from '@/utils/formatCurrency'
import { ACTION_LOADING_MIN_MS, LOADING_ANIMATION_MIN_MS, waitForMilliseconds } from '@/utils/timing'
import {
  DELETE_ACCOUNT_CONTROL_IDS,
  DELETE_ACCOUNT_FIELDS,
  DELETE_ACCOUNT_NAME_MISMATCH_MESSAGE,
  EDIT_ACCOUNT_IDENTITY_CONTROL_IDS,
  EDIT_ACCOUNT_IDENTITY_FIELD_IDS,
  EDIT_ACCOUNT_IDENTITY_FIELDS,
  getArchiveBlockedByLinkReason,
  getArchiveReason,
} from '@/pages/accounts/detail/constants/accountDetail'
import { BankLinkSection } from '@/pages/accounts/detail/components/bank-link/Section'
import { useAccountBankLink } from '@/pages/accounts/detail/components/bank-link/useAccountBankLink'
import {
  createIdentityFormValues,
  getIdentityFieldErrors,
  getIdentityUpdatePayload,
  getReadOnlySaveReason,
  type IdentityFormValues,
} from '@/pages/accounts/detail/utils/identityForm'
import { AccountArchiveSection } from './sections/ArchiveSection'
import { DeleteAccountPanel } from './sections/DeletePanel'
import { AccountDetailsSection } from './sections/DetailsSection'
import { EditModalFooter } from './layout/Footer'
import { EditModalHeader } from './layout/Header'
import { EditModalSideRail } from './layout/SideRail'
import { AccountIdentitySection } from './sections/IdentitySection'
import type { DeleteStage } from './types'

type EditAccountIdentityModalProps = {
  open: boolean
  account: Account
  onClose: () => void
  /** Runs once the modal has finished leaving, which the page's own delete exit waits on */
  onExitComplete?: () => void
  onDeleteStarted: (account: Account) => void
  onDeleted: (account: Account) => void
  onDeleteFailed: () => void

  /** Brings the Bank link section into view on opening, for an opening from the card's Bank sync fact */
  showBankLink?: boolean
}

// Set on the heading inside the header component, which the dialog is labelled by
const EDIT_ACCOUNT_IDENTITY_TITLE_ID = 'edit-account-identity-title'

// The Bank link section is scrolled to once the panel has finished coming in, since a scroll measured
// while the panel still moves lands short. The gap leaves the section's heading clear of the header
const BANK_LINK_SCROLL_DELAY_MS = 260
const BANK_LINK_SCROLL_GAP_PX = 16

/**
 * Coordinates account identity edits, archive changes, and destructive deletion from one modal workflow
 *
 * Opens whether or not the currency table arrived. Everything except the credit limit is independent of
 * it, and that one field locks when the account's currency is missing from the table, since its
 * stored amount can only be read or written through that currency's decimal places
 */
export default function EditAccountIdentityModal({
  open,
  account,
  onClose,
  onExitComplete,
  onDeleteStarted,
  onDeleted,
  onDeleteFailed,
  showBankLink = false,
}: EditAccountIdentityModalProps) {
  const { data: currencies = [] } = useCurrencies()
  const currencyState = useCurrencyListState()
  const updateAccount = useUpdateAccount()
  const deleteAccount = useDeleteAccount({ minimumPendingMs: ACTION_LOADING_MIN_MS })
  const {
    data: taxAdvantagedCategories = [],
    error: taxAdvantagedCategoriesError,
    isError: taxAdvantagedCategoriesFailed,
  } = useTaxAdvantagedCategories()
  const [form, setForm] = useState<IdentityFormValues>(() => createIdentityFormValues(account, currencies))
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleteStage, setDeleteStage] = useState<DeleteStage>('idle')
  const [deleteNameInput, setDeleteNameInput] = useState('')
  const [saveDelayPending, setSaveDelayPending] = useState(false)
  const institutionModal = useInstitutionModal()
  const {
    shown: showsBankLinkSection,
    ownPersonal,
    status: bankStatus,
    statusError: bankStatusError,
  } = useAccountBankLink(account)
  const bankLink = bankStatus?.link ?? null
  const prefersReducedMotion = useReducedMotion()
  const scrollAreaRef = useRef<HTMLDivElement>(null)
  const bankLinkSectionRef = useRef<HTMLDivElement>(null)

  // Scrolled by hand inside the modal's own scroll area, since scrollIntoView also scrolls the page behind
  useEffect(() => {
    if (!open || !showBankLink) return undefined
    const timer = window.setTimeout(() => {
      const area = scrollAreaRef.current
      const section = bankLinkSectionRef.current
      if (!area || !section) return
      const offset = section.getBoundingClientRect().top - area.getBoundingClientRect().top
      area.scrollTo({
        top: area.scrollTop + offset - BANK_LINK_SCROLL_GAP_PX,
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
      })
    }, BANK_LINK_SCROLL_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [open, showBankLink, prefersReducedMotion])

  const isRevolving = account.account_kind === 'revolving'
  // A property or vehicle can't be linked, and one linked before that was so keeps the field to unlink it by
  const canLinkTaxAdvantagedCategory =
    account.account_kind === 'asset' &&
    account.group_id === null &&
    !account.is_archived &&
    (!isValueAccount(account) || account.tax_advantaged_category_id !== null)
  const selectedCurrencySymbol = currencies.some((currency) => currency.id === account.currency)
    ? formatCurrencySymbol(account.currency)
    : ''
  const knownCreditLimitExponent = findCurrencyExponent(currencies, account.currency)
  const isCreditLimitLocked = isRevolving && knownCreditLimitExponent === null
  const refusal = useRefusedSubmit<(typeof EDIT_ACCOUNT_IDENTITY_FIELDS)[number]>(
    getIdentityFieldErrors(form, isRevolving),
    EDIT_ACCOUNT_IDENTITY_FIELDS,
    EDIT_ACCOUNT_IDENTITY_CONTROL_IDS,
  )

  // A user who may only read their data holds back every field, Save, archiving and deleting. An account
  // that is read-only for its own reason holds back its fields and Save, but still archives and deletes
  const personReason = useReadOnlyReason()
  const fieldsReason = personReason ?? account.read_only_reason ?? null
  const readOnlySaveReason = personReason ?? getReadOnlySaveReason(account, form)
  const canDelete = deleteNameInput === account.name
  const deleteRefusal = useRefusedSubmit(
    { deleteName: canDelete ? undefined : DELETE_ACCOUNT_NAME_MISMATCH_MESSAGE },
    DELETE_ACCOUNT_FIELDS,
    DELETE_ACCOUNT_CONTROL_IDS,
  )

  const readyCreditLimit =
    knownCreditLimitExponent === null ? null : fromMinorUnits(account.credit_limit, knownCreditLimitExponent)

  // Each opening reseeds the form, so it also gets one new chance to restore a blank stored limit
  useRestoreOnceWhenReady({
    open,
    shouldRestore: isCreditLimitLocked && account.credit_limit !== null,
    readyValue: readyCreditLimit,
    restore: (creditLimit) =>
      setForm((current) => ({
        ...current,
        credit_limit: creditLimit,
      })),
  })

  // The modal stays mounted between openings, so everything typed, failed or half-confirmed last time is
  // cleared on the way in, along with the hold a successful save keeps on Save while the modal closes.
  // Without this, cancelling an edit and reopening shows the discarded values back, and reopening after a
  // save shows Save still spinning with no way to save or close.
  // Adjusting state during the render that opens it, rather than in an effect, keeps the reset in the same
  // render the fields first appear in, so no stale value is ever painted
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setForm(createIdentityFormValues(account, currencies))
      setSubmitError(null)
      setDeleteError(null)
      refusal.reset()
      deleteRefusal.reset()
      setDeleteStage('idle')
      setDeleteNameInput('')
      setSaveDelayPending(false)
      institutionModal.close()
    }
  }

  const taxAdvantagedCategoryOptions = useMemo<DropdownOption[]>(
    () => [
      { value: '', label: 'None' },
      ...taxAdvantagedCategories
        .filter((plan) => plan.group_id === null && plan.currency === account.currency)
        .map((plan) => ({ value: plan.id, label: plan.name })),
    ],
    [account.currency, taxAdvantagedCategories],
  )

  /**
   * Updates one form field
   */
  const setField = <K extends keyof IdentityFormValues>(field: K, value: IdentityFormValues[K]) => {
    setForm((current) => ({ ...current, [field]: value }))
    setSubmitError(null)
  }

  /**
   * Selects a newly created institution without leaving the edit modal, and leaves the
   * selection alone after a correction, which changes an institution rather than the choice
   */
  const handleInstitutionSaved = (institution: Institution) => {
    if (!institutionModal.institution) setField('institution_id', institution.id)
    institutionModal.close()
  }

  /**
   * Validates the form, submits the allowed account fields, and holds the save spinner briefly
   */
  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (readOnlySaveReason || isBusy || deleteStage !== 'idle' || !refusal.guard()) return

    setSubmitError(null)
    setSaveDelayPending(true)
    const minimumDelay = waitForMilliseconds(LOADING_ANIMATION_MIN_MS)

    try {
      await updateAccount.mutateAsync({
        accountId: account.id,
        payload: getIdentityUpdatePayload({
          form,
          isRevolving,
          canLinkTaxAdvantagedCategory,
          currencies,
          accountCurrency: account.currency,
        }),
      })
      await minimumDelay
      onClose()
    } catch (error) {
      await minimumDelay
      setSubmitError(error instanceof Error ? error.message : 'Failed to update account.')
      setSaveDelayPending(false)
    }
  }

  /**
   * Starts the delete confirmation flow and restores the archive toggle to its persisted state
   */
  const handleStartDeleteAccount = () => {
    setField('is_archived', account.is_archived)
    setDeleteError(null)
    setDeleteStage('confirm')
  }

  /**
   * Converts a delete intent into an archive edit so the form remains the source of the pending change
   *
   * The pressed button leaves with the panel, so focus moves to the switch it turned on, beside the
   * warning that says what archiving records
   */
  const handleArchiveInstead = () => {
    setDeleteError(null)
    setDeleteNameInput('')
    deleteRefusal.reset()
    setDeleteStage('idle')
    setField('is_archived', true)
    document.getElementById(EDIT_ACCOUNT_IDENTITY_FIELD_IDS.archive)?.focus()
  }

  /**
   * Cancels an in-progress delete flow when the user changes archive state directly
   */
  const handleArchiveToggle = (checked: boolean) => {
    if (deleteStage !== 'idle') {
      setDeleteError(null)
      setDeleteNameInput('')
      deleteRefusal.reset()
      setDeleteStage('idle')
    }
    setField('is_archived', checked)
  }

  /**
   * Deletes the account only after the typed confirmation matches the current account name
   */
  const handleDeleteAccount = async () => {
    if (isBusy || !deleteRefusal.guard()) return
    setDeleteError(null)
    onDeleteStarted(account)

    try {
      await deleteAccount.mutateAsync(account.id)
      onDeleted(account)
    } catch (error) {
      onDeleteFailed()
      setDeleteError(error instanceof Error ? error.message : 'Failed to delete account.')
    }
  }

  const deleteLoading = deleteAccount.isPending
  const saveLoading = (updateAccount.isPending && deleteStage === 'idle') || saveDelayPending
  const isBusy = updateAccount.isPending || saveDelayPending || deleteLoading
  const hasEditableAccountContext = canLinkTaxAdvantagedCategory || isRevolving
  // Sections number in order, so each one after a section the account leaves out moves up
  const bankLinkSectionIndex = hasEditableAccountContext ? 3 : 2
  const bankLinkSectionNumber = String(bankLinkSectionIndex).padStart(2, '0')
  const visibilitySectionNumber = String(bankLinkSectionIndex + (showsBankLinkSection ? 1 : 0)).padStart(2, '0')
  const isArchiving = !account.is_archived && form.is_archived

  const archiveLinkedReason =
    bankLink && !account.is_archived ? getArchiveBlockedByLinkReason(bankLink.provider_name) : null

  // Left until the account is unlinked, so the switch gives one reason at a time
  const isArchiveBlocked = !archiveLinkedReason && !account.is_archived && account.has_transactions_after_today

  // The one reason archiving is unavailable, if any. The switch and the delete panel's shortcut each show it in a tooltip
  const archiveReason = getArchiveReason(archiveLinkedReason, isArchiveBlocked)

  // A link holds archiving back, so archiving waits until the link has been read, but only where a
  // link could exist. With bank sync not offered, a link that is still unread can't be there, so
  // archiving doesn't wait. A read that failed leaves archiving to the server. It refuses
  // a linked account with its reason
  const isLinkLoading =
    showsBankLinkSection && ownPersonal && !account.is_archived && bankStatus === undefined && bankStatusError === null

  /**
   * Blocks closing while a mutation is pending so user intent and network state cannot diverge
   */
  const requestClose = () => {
    if (isBusy) return
    onClose()
  }

  return (
    <>
      <ModalShell
        open={open}
        onClose={requestClose}
        closeDisabled={isBusy}
        onExitComplete={onExitComplete}
        titleId={EDIT_ACCOUNT_IDENTITY_TITLE_ID}
        panelClassName="flex max-h-[84vh] w-full max-w-2xl overflow-hidden"
        level="stacked"
      >
        <EditModalSideRail />

        {/* No layout animation here, for the reason given beside the panel in components/modal/Shell.tsx.
            The sections that appear and disappear animate their own height instead, and this form follows
            them because it is sized by what it holds */}
        <form onSubmit={handleSubmit} className="flex min-h-0 w-full flex-col" noValidate>
          <EditModalHeader accountType={account.account_type} isBusy={isBusy} onClose={requestClose} />

          {/* The tooltips of a linked account flip and shift to stay within what this area shows, since the
              Sync details and balance reasons need the room. Any other account's tooltips rise over the
              header */}
          <div
            ref={scrollAreaRef}
            className={MODAL_BODY_CLASS_NAME.stacked}
            data-tooltip-bounds={bankLink ? true : undefined}
            data-dropdown-bounds
          >
            <div className="space-y-5">
              {/* A read-only account keeps its details as they are, with each field held back in the
                  transaction form's muted look. Archiving and deleting stay open below */}
              {fieldsReason && (
                <span className="flex min-w-0">
                  <ReadOnlyReasonPill reason={fieldsReason} focusable />
                </span>
              )}
              {/* A block of its own, so the sections inside keep the gap the sections outside have, which
                  a fieldset that only passes its children through to the parent would lose */}
              <fieldset disabled={fieldsReason !== null} className="min-w-0 space-y-5">
                <AccountIdentitySection
                  form={form}
                  fieldErrors={refusal.errors}
                  accountInstitution={account.institution}
                  setField={setField}
                  onCreateInstitution={institutionModal.openForCreate}
                  onCorrectInstitution={institutionModal.openForCorrection}
                  readOnly={fieldsReason !== null}
                />

                {hasEditableAccountContext && (
                  <AccountDetailsSection
                    form={form}
                    fieldErrors={refusal.errors}
                    canLinkTaxAdvantagedCategory={canLinkTaxAdvantagedCategory}
                    isRevolving={isRevolving}
                    isCreditLimitLocked={isCreditLimitLocked}
                    readOnly={fieldsReason !== null}
                    currencyState={currencyState}
                    selectedCurrencySymbol={selectedCurrencySymbol}
                    creditLimitExponent={knownCreditLimitExponent ?? DEFAULT_MINOR_UNIT_EXPONENT}
                    taxAdvantagedCategoryOptions={taxAdvantagedCategoryOptions}
                    taxAdvantagedCategoriesError={taxAdvantagedCategoriesError}
                    taxAdvantagedCategoriesFailed={taxAdvantagedCategoriesFailed}
                    setField={setField}
                  />
                )}
              </fieldset>

              {showsBankLinkSection && (
                <div ref={bankLinkSectionRef}>
                  <BankLinkSection
                    account={account}
                    sectionNumber={bankLinkSectionNumber}
                    autoFocus={showBankLink}
                    onFinished={requestClose}
                  />
                </div>
              )}

              <AccountArchiveSection
                sectionNumber={visibilitySectionNumber}
                isArchived={form.is_archived}
                isArchiving={isArchiving}
                isLinkLoading={isLinkLoading}
                archiveReason={archiveReason}
                currentBalance={account.current_balance}
                currency={account.currency}
                figure={getAccountFigure(account)}
                onToggle={handleArchiveToggle}
              />

              {/* Starts where the sections' content does, as the delete panel does */}
              <FormError message={submitError} className="ml-6 min-[1050px]:ml-7" />

              <DeleteAccountPanel
                account={account}
                deleteStage={deleteStage}
                deleteNameInput={deleteNameInput}
                deleteError={deleteError}
                deleteLoading={deleteLoading}
                isBusy={isBusy}
                nameError={deleteRefusal.errors.deleteName}
                blockedReason={deleteRefusal.blockedReason}
                isLinkLoading={isLinkLoading}
                archiveReason={archiveReason}
                onArchiveInstead={handleArchiveInstead}
                onContinue={() => {
                  setDeleteStage('type-name')
                }}
                onDelete={handleDeleteAccount}
                onNameChange={(value) => {
                  setDeleteNameInput(value)
                  setDeleteError(null)
                }}
              />
            </div>
          </div>

          <EditModalFooter
            deleteStage={deleteStage}
            isBusy={isBusy}
            saveLoading={saveLoading}
            saveBlockedReason={readOnlySaveReason ?? refusal.blockedReason}
            deleteBlockedReason={personReason}
            onCancel={requestClose}
            onStartDelete={handleStartDeleteAccount}
            keepsToastClear={showsBankLinkSection}
          />
        </form>
      </ModalShell>
      <InstitutionModal
        key={institutionModal.key}
        open={institutionModal.open}
        initialName={institutionModal.name}
        institution={institutionModal.institution}
        onClose={institutionModal.close}
        onSaved={handleInstitutionSaved}
      />
    </>
  )
}
