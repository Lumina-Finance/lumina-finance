import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import {
  COLLAPSIBLE_SECTION_EASE,
  COLLAPSIBLE_SECTION_TRANSITION_SECONDS,
} from '@/components/collapsible-section/motion'
import { useAccounts } from '@/api/accounts'
import { useTransaction } from '@/api/transactions'
import { useBankLinksByAccount, useRestoreBankValue, type EditableBankField } from '@/api/bank-sync'
import type { Transaction } from '@/api/transactions'
import { useCategories, type Category } from '@/api/categories'
import { useCurrencies } from '@/api/currency'
import { useCurrencyListState } from '@/hooks/useCurrencyListState'
import { CURRENCY_LIST_LOADING } from '@/utils/currencyStatus'
import { isValueAccount } from '@/utils/accountValue'
import { formatCurrencySymbol } from '@/utils/formatCurrency'
import { DEFAULT_MINOR_UNIT_EXPONENT, findCurrencyExponent } from '@/utils/moneyInput'
import { useAuth } from '@/hooks/useAuth'
import { getTodayYmd } from '@/utils/date'
import { getSaveFailureMessage } from '@/utils/createFailure'
import { isOwnPersonalAccount } from '@/utils/bankSync'
import { CONTENT_EASE_CURVE } from '@/utils/widthEase'
import {
  KIND_LABELS,
  REVIEW_SWAP_DURATION_S,
  REVIEW_SWAP_OFFSET_PX,
  TRANSACTION_MODAL_FIELD_IDS,
} from '@/components/transactions/transaction-modal/constants'
import {
  buildInitialTransactionForm,
  buildReviewItemForm,
} from '@/components/transactions/transaction-modal/utils/initialForm'
import { buildCurrencyOptions } from '@/components/transactions/transaction-modal/utils/options'
import { describeReadOnlyAccount, getAccountWriteBlockReason } from '@/components/transactions/utils/createBlockReason'
import { getRuleFillLines } from '@/components/transactions/transaction-modal/utils/ruleFill'
import {
  getTransactionProblems,
  isSymmetricTransferForm,
  VALUE_DATE_AFTER_TODAY_MESSAGE,
} from '@/components/transactions/transaction-modal/utils/validation'
import {
  getTransactionFieldLayout,
  orderAccountFields,
} from '@/components/transactions/transaction-modal/utils/accountFields'
import { useActionClosedReason } from '@/api/action-status'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import { useHeldSubmit, useRefusedSubmit } from '@/hooks/useRefusedSubmit'
import { useMoneyFormatters } from '@/hooks/useMoneyFormatters'
import { usePendingLinks } from '@/components/transactions/transaction-modal/hooks/usePendingLinks'
import { useRefundRoom } from '@/components/transactions/transaction-modal/hooks/useRefundRoom'
import { revealIfHidden } from '@/components/transactions/transaction-modal/utils/reveal'
import { getReviewSubmitHold } from '@/components/transactions/transaction-modal/utils/reviewSubmit'
import { getBankMoveRefusal } from '@/components/transactions/transaction-modal/utils/bankMove'
import { getBankValueCaptions, getReviewAmountNote } from '@/components/transactions/transaction-modal/utils/bankValues'
import { amountToInputString } from '@/components/transactions/transaction-modal/utils/money'
import {
  NO_SUPPLIED_DAYS,
  getShownSuppliedDaysError,
  getSuppliedDays,
} from '@/components/transactions/transaction-modal/utils/suppliedDays'
import type {
  CreateTransactionModalProps,
  TransactionFormFieldErrors,
  TransactionFormValues,
  TransactionPartForm,
} from '@/components/transactions/transaction-modal/types'
import TransactionDetailsSection, {
  type SplitFieldProps,
} from '@/components/transactions/transaction-modal/sections/DetailsSection'
import TransactionModalFooter from '@/components/transactions/transaction-modal/layout/Footer'
import TransactionReviewFooter from '@/components/transactions/transaction-modal/layout/ReviewFooter'
import BankFilingCard from '@/components/transactions/transaction-modal/controls/BankFilingCard'
import InertWhileLeaving from '@/components/transactions/transaction-modal/controls/InertWhileLeaving'
import { FileText, HandCoins, Landmark, ReceiptText, Split } from 'lucide-react'
import { useAsideRoom } from '@/components/modal/asideRoom'
import { ModalTitledPanel } from '@/components/modal/TitledPanel'
import { FormError } from '@/components/forms/FormError'
import TransactionBankSourcePanel, {
  TransactionBankSourceCard,
} from '@/components/transactions/transaction-modal/controls/BankSourcePanel'
import TransactionBankValueCaption from '@/components/transactions/transaction-modal/controls/BankValueCaption'
import TransactionReferenceCreationModals from '@/components/transactions/transaction-modal/modals/ReferenceCreationModals'
import TransactionReferencesSection from '@/components/transactions/transaction-modal/sections/ReferencesSection'
import {
  getSplitBlockedReason,
  PART_DELETE_REASON,
  PART_LOCKED_REASON,
  getSplitRemainder,
  newPart,
  removeSplit,
  startSplit,
} from '@/components/transactions/transaction-modal/utils/split'
import TransactionTypeDirectionSection from '@/components/transactions/transaction-modal/sections/TypeDirectionSection'
import { useTransactionFormState } from '@/components/transactions/transaction-modal/hooks/useFormState'
import { useTransactionReferenceCreationModals } from '@/components/transactions/transaction-modal/hooks/useReferenceCreationModals'
import { useRestoreLockedAmount } from '@/components/transactions/transaction-modal/hooks/useRestoreLockedAmount'
import { useCategoryField } from '@/components/transactions/transaction-modal/hooks/useCategoryField'
import { useMerchantField } from '@/components/transactions/transaction-modal/hooks/useMerchantField'
import { useTagField } from '@/components/transactions/transaction-modal/hooks/useTagField'
import { useAccountField } from '@/components/transactions/transaction-modal/hooks/useAccountField'
import { useDeferredTransactionRefresh } from '@/components/transactions/transaction-modal/hooks/useDeferredRefresh'
import { useTransactionDeletion } from '@/components/transactions/transaction-modal/hooks/useDeletion'
import { useTransactionSubmit } from '@/components/transactions/transaction-modal/hooks/useSubmit'
import { useTransactionShortcuts } from '@/components/transactions/transaction-modal/hooks/useShortcuts'
import { DateStepHighlightContext } from '@/components/transactions/transaction-modal/controls/dateStepHighlight'
import { ShortcutHintsVisibleContext } from '@/components/transactions/transaction-modal/controls/shortcutHintsVisible'
import HeaderActionButton from '@/components/transactions/transaction-modal/controls/HeaderActionButton'
import TransactionModalLinkedRefundsSection from '@/components/transactions/transaction-modal/sections/LinkedRefundsSection'
import {
  buildRefundNote,
  canLinkAsRefund,
  getRefundAccounts,
  getSelectableAccounts,
  getLinkedTransactionIds,
  isRefundable,
} from '@/components/transactions/transaction-modal/utils/refund'
import {
  TransactionModalIdSuffix,
  getTransactionModalIds,
  suffixControlIds,
} from '@/components/transactions/transaction-modal/ids'
import TransactionModalLinkedDeleteConfirm from '@/components/transactions/transaction-modal/modals/LinkedDeleteConfirm'

/** Names a field's restore action. Focus returns to it when its restore fails */
function getRestoreActionId(field: EditableBankField): string {
  return `txn-${field}-restore`
}

/**
 * Modal for creating or editing a transaction, including symmetric transfers that record a
 * linked debit and credit across two accounts, and inline creation of merchants, categories,
 * and tags without leaving the form
 *
 * Cache invalidation for the affected accounts and transaction lists is deferred until the
 * modal closes, so a session of edits refreshes the page once instead of behind the open
 * modal after every save
 *
 * Given a new bank item, it reviews that instead: the form starts from what the bank sent, in the
 * item's account, with a filing card showing what was sent, and the footer adds the item to the
 * ledger, updating the ledger and the review block together, or dismisses it, leaving the
 * ledger as it is
 */
export default function CreateTransactionModal({
  open,
  onClose,
  transaction,
  refundOf,
  onStageRefund,
  refundRoom: refundRoomLimit,
  defaultAccountId,
  defaultCurrency,
  readOnly: readOnlyProp = false,
  reviewItem,
  onReviewDecided,
}: CreateTransactionModalProps) {
  const editing = !!transaction
  const refunding = !editing && !!refundOf
  const idSuffix = refunding ? '-refund' : ''
  const submitErrorId = getTransactionModalIds(idSuffix).submitError
  // The refund modal keeps its form between opens, so each open remounts it to start from the expense again
  const [refundModal, setRefundModal] = useState({ open: false, key: 0 })
  const { user } = useAuth()
  const { data: accounts = [] } = useAccounts()
  const { data: categories = [] } = useCategories()
  const { data: currencies = [] } = useCurrencies()
  const linksByAccount = useBankLinksByAccount()
  const currencyState = useCurrencyListState()
  const selectableAccounts = useMemo(
    () => getSelectableAccounts(accounts, reviewItem?.account_id, refundOf?.currency),
    [accounts, refundOf?.currency, reviewItem?.account_id],
  )
  const prefersReducedMotion = useReducedMotion()
  const refundMoveSeconds = prefersReducedMotion ? 0 : COLLAPSIBLE_SECTION_TRANSITION_SECONDS
  const reviewAccount = reviewItem && accounts.find((account) => account.id === reviewItem.account_id)
  const reviewCurrency = reviewAccount?.currency ?? ''

  // Build the initial form from the bank item (review), the existing transaction (edit) or sensible
  // defaults (create)
  const initialForm = useMemo<TransactionFormValues>(() => {
    if (reviewItem) return buildReviewItemForm(reviewItem, reviewCurrency, currencies)
    return buildInitialTransactionForm({
      transaction,
      refundOf,
      refundRoom: refundRoomLimit,
      categories,
      currencies,
      selectableAccounts,
      defaultAccountId,
      defaultCurrency,
      timeZone: user?.tz,
    })
  }, [
    transaction,
    refundOf,
    refundRoomLimit,
    reviewItem,
    reviewCurrency,
    categories,
    currencies,
    defaultAccountId,
    defaultCurrency,
    selectableAccounts,
    user?.tz,
  ])

  const {
    form,
    setForm,
    submitError,
    setSubmitError,
    submitErrorTitle,
    setSubmitErrorTitle,
    directionHighlightKey,
    clearSubmitError,
    applyKindChange,
    handleField,
    handleAmountChange,
  } = useTransactionFormState(initialForm, Boolean(reviewItem))

  const selectedAccount = useMemo(
    () => accounts.find((account) => account.id === form.account_id),
    [accounts, form.account_id],
  )
  const selectedCounterpartyAccount = useMemo(
    () => accounts.find((account) => account.id === form.counterparty_account_id),
    [accounts, form.counterparty_account_id],
  )

  // While the user may only read their data, a transaction opens read-only as an archived account's does,
  // and a form for a new one or a bank item can't be sent, with this reason on its submit
  const personReadOnlyReason = useReadOnlyReason()
  const accountWriteBlockReason = getAccountWriteBlockReason(selectedAccount)
  const readOnly = editing && (readOnlyProp || personReadOnlyReason !== null || accountWriteBlockReason !== undefined)

  // A restored bank value is already saved, so the transaction as the restore answered it is the one a
  // save compares the form with, and its bank source says which fields are still edited. The form
  // itself was built from the transaction as opened and isn't built again
  const restoreBankValue = useRestoreBankValue()
  const [restoredTransaction, setRestoredTransaction] = useState<Transaction | null>(null)
  const storedTransaction = restoredTransaction ?? transaction
  const bankSource = storedTransaction?.bank_source ?? null

  // A bank item is the bank's own record of its day, so the rule keeping manual entries off the days
  // a linked account's bank supplies doesn't apply to it
  const suppliedDays = reviewItem
    ? NO_SUPPLIED_DAYS
    : getSuppliedDays({
        form,
        transaction: storedTransaction,
        recordedAccount: selectedAccount,
        counterpartyAccount: selectedCounterpartyAccount,
        linksByAccount,
      })

  // The account the stored transaction sits in. A bank-imported one can't leave it while it is linked
  const sourceAccount = storedTransaction && accounts.find((account) => account.id === storedTransaction.account_id)
  const sourceLink = storedTransaction && linksByAccount.get(storedTransaction.account_id)

  // Shown as soon as another account is picked, since picking one is already a finished answer
  const bankMoveRefusal = getBankMoveRefusal({
    accountId: form.account_id,
    transaction: storedTransaction,
    sourceAccount,
    linksByAccount,
  })

  const { merchantModal, categoryModal, tagModal } = useTransactionReferenceCreationModals()

  const accountHoldsValue = isValueAccount(selectedAccount)
  const categoryField = useCategoryField({
    categories,
    accountHoldsValue,
    readOnly,
    form,
    applyKindChange,
    clearSubmitError,
    closeModal: categoryModal.closeModal,
  })

  const merchantField = useMerchantField({
    open,
    categoryById: categoryField.categoryById,
    categoryOptions: categoryField.categoryOptions,
    selectedCategory: categoryField.selectedCategory,
    form,
    setForm,
    applyKindChange,
    clearSubmitError,
    readOnly,
    setSubmitError,
    setSubmitErrorTitle,
    closeModal: merchantModal.closeModal,
  })

  // The lines beneath the fields a bank item's import rules filled in, each gone once its field changes
  const ruleLines = useMemo(() => getRuleFillLines(reviewItem?.rule_fill ?? null, form), [reviewItem?.rule_fill, form])
  const ruleFilledTags = useMemo(
    () => reviewItem?.rule_fill?.tags.map((tag) => ({ id: tag.id, name: tag.name, group_id: null })),
    [reviewItem?.rule_fill],
  )

  const tagField = useTagField({
    open,
    groupId: selectedAccount?.group_id,
    form,
    setForm,
    // A tag a rule filled in may sit past the first page of tags, so it is named from the rule's fill
    transactionTags: transaction?.tags ?? ruleFilledTags,
    closeModal: tagModal.closeModal,
  })

  // A bank item's transfer can only name one of the user's own personal accounts, the only kind the
  // server takes, so any other is left off the list rather than refused once the form is filled in
  const counterpartyAccounts = useMemo(
    () =>
      reviewItem ? accounts.filter((account) => user !== null && isOwnPersonalAccount(account, user.id)) : accounts,
    [reviewItem, accounts, user],
  )

  const accountField = useAccountField({
    accounts,
    counterpartyAccounts,
    selectableAccounts,
    editing,
    storedAccountId: storedTransaction?.account_id,
    selectedAccount,
    form,
    setForm,
    clearSubmitError,
    tagById: tagField.tagById,
  })

  const currencyOptions = useMemo(() => buildCurrencyOptions(currencies, form.currency), [currencies, form.currency])
  const selectedCurrency = currencies.find((c) => c.id === form.currency)
  const selectedCurrencySymbol = selectedCurrency ? formatCurrencySymbol(selectedCurrency.id) : ''
  const knownCurrencyExponent = findCurrencyExponent(currencies, form.currency)
  const selectedCurrencyExponent = knownCurrencyExponent ?? DEFAULT_MINOR_UNIT_EXPONENT

  // Asked of this transaction's own currency rather than of the table as a whole, so a currency the
  // table does not carry keeps the field locked instead of unlocking it empty over a stored amount.
  // Editing only: an edit leaves a locked amount out of the patch, where a create would post the
  // blank it leaves behind as a zero, and a new transaction has no stored amount to lock over
  const isAmountLocked = editing && knownCurrencyExponent === null

  // Filled in from the saved amount. After a restore that is the bank's rather than the one the
  // modal opened with
  useRestoreLockedAmount({ open, transaction: storedTransaction, currencies, isAmountLocked, setForm })

  const isSymmetricTransfer = isSymmetricTransferForm(form)
  const fieldLayout = getTransactionFieldLayout({ isSymmetricTransfer, direction: form.direction })

  // A refund can't give back more than is left of its expense, so the amount field says so
  const { formatCurrency } = useMoneyFormatters()
  const refundLimit =
    refunding && refundOf && refundRoomLimit !== undefined
      ? {
          minor: Math.max(refundRoomLimit, 0),
          exponent: selectedCurrencyExponent,
          message:
            refundRoomLimit > 0
              ? `Only ${formatCurrency(refundRoomLimit, refundOf.currency)} is left to refund`
              : 'This expense is already fully refunded',
        }
      : undefined
  const formatFormAmount = (minorUnits: number) => formatCurrency(minorUnits, form.currency)
  const today = getTodayYmd(user?.tz)
  const isAfterValueDates = (iso: string) => accountHoldsValue && iso > today
  const problems = getTransactionProblems(form, {
    editing,
    stored: storedTransaction,
    refundLimit,
    isAmountLocked,
    partsMoney: { exponent: knownCurrencyExponent, formatAmount: formatFormAmount },
    savedNotes: storedTransaction ? (storedTransaction.notes ?? null) : undefined,
    today,
    isBalanceAdjustmentCategory: categoryField.isBalanceAdjustmentCategory,
    selectedAccount,
    selectedCounterpartyAccount,
  })
  // A date on days a linked account's bank supplies is shown at once under the date row. It names a
  // provider and a date, too long for the label row beside Date. It is a problem like any other too, so
  // a press refuses it
  const suppliedDaysError = getShownSuppliedDaysError(suppliedDays, problems.date)
  if (suppliedDaysError) problems.date = suppliedDaysError
  // So is a bank transaction moved out of its linked account. The account field shows it at once
  if (bankMoveRefusal && !problems.account_id) problems.account_id = bankMoveRefusal
  const refusedSubmit = useRefusedSubmit(
    problems,
    fieldLayout.order,
    suffixControlIds(fieldLayout.controlIds, idSuffix),
  )

  // Saving a change to a stored transaction adds nothing, so only a new transaction, a refund and an
  // approved bank item are held back, whatever the form says. Every way to submit goes through the
  // guard, so the shortcut and Enter in a field stop where the button does
  const addPausedReason = useActionClosedReason('add_transaction', !editing)
  const refusal = useHeldSubmit(refusedSubmit, addPausedReason)
  const reviewHold = getReviewSubmitHold(reviewAccount, refusal.blockedReason, readOnly)
  const showError = (field: keyof TransactionFormFieldErrors) => refusal.errors[field]

  // A part is changed in its own window but split only from its split transaction
  const isPart = Boolean(storedTransaction?.split_parent_id)
  const splitRemainder = getSplitRemainder(form, knownCurrencyExponent)
  const updateParts = (
    update: (parts: TransactionPartForm[], current: TransactionFormValues) => TransactionPartForm[],
  ) => setForm((current) => (current.parts ? { ...current, parts: update(current.parts, current) } : current))
  const changePart = (key: string, change: Partial<TransactionPartForm>) =>
    updateParts((parts) => parts.map((part) => (part.key === key ? { ...part, ...change } : part)))

  // The part whose dropdown opened the category dialogue, so the category it creates goes to that part
  const [creatingPartKey, setCreatingPartKey] = useState('')
  const canSplitHere = !isPart
  const splitField: SplitFieldProps | undefined = !canSplitHere
    ? undefined
    : {
        parts: form.parts ?? null,
        partCategoryOptions: categoryField.categoryOptions.filter(
          (option) => categoryField.categoryById.get(option.value)?.kind !== 'transfer',
        ),
        currencySymbol: selectedCurrencySymbol,
        currencyExponent: selectedCurrencyExponent,
        error: showError('parts'),
        remainderText:
          splitRemainder === null
            ? null
            : splitRemainder >= 0
              ? `${formatFormAmount(splitRemainder)} left to split`
              : `${formatFormAmount(-splitRemainder)} over the total`,
        isUnbalanced: splitRemainder !== null && splitRemainder !== 0,
        onPartChange: changePart,
        onAddPart: () => updateParts((parts, current) => [...parts, newPart(current)]),
        onRemovePart: (key) => updateParts((parts) => parts.filter((part) => part.key !== key)),
        onRemoveSplit: () => setForm(removeSplit),
        onCreateCategory: (key, name) => {
          setCreatingPartKey(key)
          categoryModal.openModal(name)
        },
        // On a phone the parts open far below Split, where the press would seem to do nothing
        onShown: (box) => revealIfHidden(box, Boolean(prefersReducedMotion)),
      }

  // While split, only a part's dropdown creates a category. A transfer category can't go on a part, so
  // the part is left as it was
  const giveCategoryToPart = (category: Category) => {
    if (category.kind !== 'transfer') changePart(creatingPartKey, { category_id: category.id })
    categoryModal.closeModal()
  }

  // While split, the merchant chosen or created above goes to every part
  const giveMerchantToParts = (merchantId: string) =>
    updateParts((parts) => parts.map((part) => ({ ...part, merchant_id: merchantId })))

  // Going on to the next item swaps the item under the open modal, so the form starts over from it and
  // slides in. The first item doesn't, since it arrives with the modal
  const [formItemId, setFormItemId] = useState(reviewItem?.id)
  const [isItemSwapped, setIsItemSwapped] = useState(false)
  if (reviewItem && reviewItem.id !== formItemId) {
    setFormItemId(reviewItem.id)
    setIsItemSwapped(true)
    setForm(initialForm)
    refusal.reset()
    setSubmitError('')
    setSubmitErrorTitle('')
  }

  // The form scrolls on a short screen, so the next item's form starts from its top, at its card
  const formBodyRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (isItemSwapped) formBodyRef.current?.scrollTo({ top: 0 })
  }, [reviewItem?.id, isItemSwapped])

  // A bank item's form is longer than the usual one, with its source panel above the fields. Its failed
  // save message sits at the foot of the form, below the fold on a short screen, so once it appears it is
  // scrolled into view wherever anything hides it. A form that is not for a bank item is left as it was
  const isBankItem = Boolean(reviewItem)
  useEffect(() => {
    if (!submitError || !isBankItem) return
    revealIfHidden(
      formBodyRef.current?.querySelector<HTMLElement>(`#${submitErrorId}`) ?? null,
      Boolean(prefersReducedMotion),
    )
  }, [submitError, isBankItem, prefersReducedMotion, submitErrorId])

  const { openRef, recordCreatedAccountId, flushDeferredRefresh, closeModal } = useDeferredTransactionRefresh({
    open,
    onClose,
  })

  // The links shown and asked about on delete come from the live copy, since the transaction the modal
  // opened with is the list row as it stood then
  const liveTransaction = useTransaction(transaction?.id).data ?? transaction
  const linkedIds = liveTransaction ? getLinkedTransactionIds(liveTransaction) : []

  // Links, unlinks and refunds made in this window are held until Save and dropped on Cancel
  const pending = usePendingLinks(editing ? liveTransaction : undefined, recordCreatedAccountId)
  const refundRoom = useRefundRoom(editing ? liveTransaction : undefined, pending)

  // A link or refund held for Save would fold away out of sight once split, and Save would then be refused
  const splitBlockedReason = getSplitBlockedReason(
    form,
    storedTransaction,
    Boolean(selectedAccount?.group_id),
    refunding,
    pending.links.length + pending.refunds.length > 0,
  )

  // Delete on a linked transaction opens a dialog asking what happens to the transactions linked to it
  const [linkedDelete, setLinkedDelete] = useState({ open: false, deleteLinked: false })

  const { deleteLoading, deleteTransaction, applyPendingDeletion } = useTransactionDeletion({
    transaction,
    linkedIds,
    readOnly,
    closeModal,
    setSubmitError,
    setSubmitErrorTitle,
  })

  const {
    handleSubmit,
    submitLoading,
    isPending,
    keepOpenAfterCreate,
    setKeepOpenAfterCreate,
    runningBalance,
    dismissReviewItem,
    dismissLoading,
  } = useTransactionSubmit({
    editing,
    transaction: storedTransaction,
    refundOfTransactionId: refunding ? refundOf?.id : undefined,
    stageRefund: refunding ? onStageRefund : undefined,
    refundMerchantName: merchantField.selectedMerchantOption?.label ?? null,
    pendingLinks: pending,
    form,
    setForm,
    guard: refusal.guard,
    resetRefusal: refusal.reset,
    setSubmitError,
    setSubmitErrorTitle,
    readOnly: reviewHold.submitReadOnly || personReadOnlyReason !== null,
    accounts,
    selectedAccount,
    selectedCurrencyExponent,
    isAmountLocked,
    deleteLoading,
    openRef,
    recordCreatedAccountId,
    flushDeferredRefresh,
    closeModal,
    reviewItem,
    onReviewDecided,
  })

  const level = refunding ? 'stacked' : 'page'
  const { hintsVisible, dateStepHighlight } = useTransactionShortcuts(idSuffix, open, {
    date: form.date,
    steppable: !readOnly,
    onDateChange: (value) => handleField('date', value),
  })

  // Links are kept for individually owned accounts, as the server does, so a group account's
  // transactions are offered neither the Refund button nor the link pickers
  const transactionCategoryKind = transaction
    ? categoryField.categoryById.get(transaction.category_id)?.kind
    : undefined
  const canLinkHere = editing && !readOnly && !selectedAccount?.group_id
  const canOfferRefund = canLinkHere && !!transaction && isRefundable(transaction, transactionCategoryKind)

  // Asked as if the refund were not linked, since unlinking in this window frees it to be linked again
  const canLinkExpense =
    canLinkHere &&
    !!liveTransaction &&
    canLinkAsRefund({ ...liveTransaction, refund_of_transaction_id: null }, transactionCategoryKind)

  // A save and a restore each write the transaction, so neither starts while the other runs
  const restoring = restoreBankValue.isPending
  const restoringField = restoring ? restoreBankValue.variables?.field : undefined
  const bankValueCaptions = getBankValueCaptions(bankSource, storedTransaction?.currency ?? form.currency, currencies)

  // The pressed action goes with its caption, so focus moves to the field it restored once the field
  // shows the bank's value, and a screen reader reads that value out. A restore that fails leaves the
  // caption, so focus goes back to its action. That action was turned off while it ran. A new object each
  // time, so a second restore of the same field moves focus again
  const [focusAfterRestore, setFocusAfterRestore] = useState<{ id: string } | null>(null)
  useEffect(() => {
    if (focusAfterRestore) document.getElementById(focusAfterRestore.id)?.focus()
  }, [focusAfterRestore])
  const [restoreFailure, setRestoreFailure] = useState<{ field: EditableBankField; message: string } | null>(null)

  const restoreField = (field: EditableBankField) => {
    if (!storedTransaction) return
    setRestoreFailure(null)

    // A split transaction's parts have to add up to the bank's amount, so the amount goes into the form
    // and Save waits until the parts add up to it, rather than being written on its own
    const bankAmount = bankSource?.bank_values.amount
    if (field === 'amount' && form.parts && bankAmount !== null && bankAmount !== undefined) {
      const size = amountToInputString(bankAmount, selectedCurrencyExponent)
      handleAmountChange(size, `${bankAmount < 0 ? '-' : '+'}${size}`)
      setFocusAfterRestore({ id: TRANSACTION_MODAL_FIELD_IDS.amount })
      return
    }
    restoreBankValue.mutate(
      { transactionId: storedTransaction.id, field },
      {
        onSuccess: (restored) => {
          setRestoredTransaction(restored)
          setFocusAfterRestore({ id: TRANSACTION_MODAL_FIELD_IDS[field] })
          if (field === 'date') {
            handleField('date', restored.dt)
            return
          }
          // The field holds the amount's size and the direction its sign, so the bank's sign goes in
          // as if typed. That sets the direction to the bank's as well
          const size = amountToInputString(restored.amount, selectedCurrencyExponent)
          handleAmountChange(size, `${restored.amount < 0 ? '-' : '+'}${size}`)
        },
        onError: (err) => {
          setRestoreFailure({ field, message: getSaveFailureMessage(err) })
          setFocusAfterRestore({ id: getRestoreActionId(field) })
        },
      },
    )
  }
  const renderBankValueCaption = (field: EditableBankField) =>
    bankSource && (
      <TransactionBankValueCaption
        id={`txn-${field}-bank-value`}
        actionId={getRestoreActionId(field)}
        bankValue={bankValueCaptions[field]?.value ?? null}
        unavailableReason={bankValueCaptions[field]?.unavailableReason ?? null}
        error={restoreFailure?.field === field ? restoreFailure.message : null}
        financial={field === 'amount'}
        restoring={restoringField === field}
        disabled={readOnly || isPending || restoring}
        onRestore={() => restoreField(field)}
      />
    )

  // A review's keep-open choice moves on to another item rather than adding more to this account
  const showRunningBalance = !editing && !reviewItem && keepOpenAfterCreate && !!selectedAccount

  // The direction toggle moves the accounts between the two fields without anything being written
  // back to the form, because the ordering is worked out here on every render
  const recordedAccountField = {
    options: accountField.accountOptions,
    selectedOption: accountField.selectedArchivedAccountOption,
    value: form.account_id,
    error: bankMoveRefusal ?? showError('account_id'),
    onChange: accountField.handleAccountChange,

    // The balance belongs to the account the transaction is recorded in, so it travels with that
    // field rather than staying under whichever dropdown happens to be on top
    runningBalance:
      showRunningBalance && selectedAccount
        ? { amount: runningBalance, currency: selectedAccount.currency }
        : undefined,
  }
  const counterpartyAccountField = {
    options: accountField.counterpartyAccountOptions,
    selectedOption: accountField.selectedArchivedCounterpartyAccountOption,
    value: form.counterparty_account_id,
    error: showError('counterparty_account_id'),
    onChange: accountField.handleCounterpartyAccountChange,
    runningBalance: undefined,
  }
  const [topAccountField, secondAccountField] = orderAccountFields(recordedAccountField, counterpartyAccountField, {
    isSymmetricTransfer,
    direction: form.direction,
  })

  // What the bank sent for the item under review, beside the modal where there is room and heading the
  // form where there isn't
  const isFilingCardBeside = useAsideRoom()
  const filingCard = reviewItem && (
    <BankFilingCard
      item={reviewItem}
      link={linksByAccount.get(reviewItem.account_id)}
      accountName={reviewAccount?.name ?? ''}
      currency={reviewCurrency}
      timeZone={user?.tz}
    />
  )

  // What the bank sent for a transaction already in the ledger, open beside the modal as a review item's card
  // is where there is room, and folded to its From strip heading the form where there isn't
  const sourceCardProps = bankSource && {
    providerName: bankSource.provider_name,
    bankValues: bankSource.bank_values,
    receivedAt: bankSource.received_at,
    timeZone: user?.tz,
    heading: sourceLink?.institution_name ?? sourceAccount?.name ?? bankSource.provider_name,
    bankAccountName: sourceLink?.external_account_name,
    currency: storedTransaction?.currency ?? form.currency,
  }
  const asideCard = filingCard || (sourceCardProps && <TransactionBankSourceCard {...sourceCardProps} />)

  // The next item's form, and its card beside it, slide in in place of the decided one's, with no exit
  const reviewSwap = {
    initial: isItemSwapped ? { opacity: 0, x: prefersReducedMotion ? 0 : REVIEW_SWAP_OFFSET_PX } : false,
    animate: { opacity: 1, x: 0 },
    transition: { duration: prefersReducedMotion ? 0 : REVIEW_SWAP_DURATION_S, ease: CONTENT_EASE_CURVE },
  } as const
  const reviewFooter = reviewItem && (
    <TransactionReviewFooter
      isPending={isPending}
      submitLoading={submitLoading}
      submitBlockedReason={personReadOnlyReason ?? reviewHold.submitBlockedReason}
      dismissLoading={dismissLoading}
      keepOpen={keepOpenAfterCreate}
      onKeepOpenChange={setKeepOpenAfterCreate}
      onDismiss={dismissReviewItem}
    />
  )

  return (
    <TransactionModalIdSuffix.Provider value={idSuffix}>
      <ShortcutHintsVisibleContext.Provider value={hintsVisible}>
        <DateStepHighlightContext.Provider value={dateStepHighlight}>
          <ModalTitledPanel
            open={open}
            titleId={refunding ? 'create-txn-title-refund' : 'create-txn-title'}
            level={level}
            title={
              reviewItem
                ? reviewItem.source === 'file'
                  ? 'Review imported transaction'
                  : 'Review bank item'
                : editing
                  ? 'Edit transaction'
                  : refunding
                    ? 'Add refund'
                    : 'Add transaction'
            }
            eyebrow={
              reviewItem
                ? `New from ${reviewItem.provider_name}`
                : isPart
                  ? 'Part of a split transaction'
                  : editing
                    ? 'Existing transaction'
                    : refunding
                      ? buildRefundNote(refundOf?.merchant_name ?? null)
                      : `${KIND_LABELS[form.kind]} transaction`
            }
            // An account the server keeps read-only isn't archived, so the header says read-only instead
            headerStatus={
              readOnly
                ? personReadOnlyReason !== null && accountWriteBlockReason === undefined
                  ? 'Read-only'
                  : describeReadOnlyAccount(selectedAccount)
                : undefined
            }
            headerAction={
              (canOfferRefund || (canSplitHere && !readOnly)) && (
                // One box for both, so the space between them closes with Refund rather than after it
                <div className="flex items-center">
                  {canSplitHere && !readOnly && (
                    <HeaderActionButton
                      Icon={Split}
                      label="Split"
                      name="Split transaction"
                      testId="split-transaction"
                      onClick={() => setForm((current) => ({ ...current, parts: startSplit(current) }))}
                      disabledReason={splitBlockedReason}
                    />
                  )}
                  {/* A split's refund links to one of its parts, from the part's own window, so Refund
                      narrows away while the transaction is split */}
                  <AnimatePresence initial={false}>
                    {canOfferRefund && !form.parts && (
                      // The space before Refund is a spacer inside the narrowing box, since padding on the box
                      // itself would stay at its full width and snap away as the box goes. Refund fades out before
                      // its box narrows and fades in once it has widened, so the box never cuts the round button.
                      // While it moves, a click or Tab can't reach it, since a viewer can't see it
                      <motion.div
                        key="refund"
                        initial={{ width: 0, opacity: 0, overflow: 'hidden', pointerEvents: 'none' }}
                        animate={{
                          width: 'auto',
                          opacity: 1,
                          transitionEnd: { overflow: 'visible', pointerEvents: 'auto' },
                          transition: {
                            width: { duration: refundMoveSeconds, ease: COLLAPSIBLE_SECTION_EASE },
                            opacity: {
                              delay: refundMoveSeconds,
                              duration: refundMoveSeconds,
                              ease: COLLAPSIBLE_SECTION_EASE,
                            },
                          },
                        }}
                        exit={{
                          width: 0,
                          opacity: 0,
                          overflow: 'hidden',
                          pointerEvents: 'none',
                          transition: {
                            opacity: { duration: refundMoveSeconds, ease: COLLAPSIBLE_SECTION_EASE },
                            width: {
                              delay: refundMoveSeconds,
                              duration: refundMoveSeconds,
                              ease: COLLAPSIBLE_SECTION_EASE,
                            },
                          },
                        }}
                      >
                        <InertWhileLeaving className={canSplitHere && !readOnly ? 'pl-2' : undefined}>
                          <HeaderActionButton
                            Icon={HandCoins}
                            label="Refund"
                            testId="transaction-refund"
                            onClick={() => setRefundModal((state) => ({ open: true, key: state.key + 1 }))}
                            disabledReason={
                              refundRoom === undefined || accounts.length === 0
                                ? 'Checking what is left to refund'
                                : refundRoom <= 0
                                  ? 'This expense is already fully refunded'
                                  : getRefundAccounts(selectableAccounts, transaction.currency).length === 0
                                    ? `You have no account in ${transaction.currency} to hold this refund`
                                    : null
                            }
                          />
                        </InertWhileLeaving>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              )
            }
            RailIcon={reviewItem ? (reviewItem.source === 'file' ? FileText : Landmark) : ReceiptText}
            railLabel={reviewItem ? 'Review' : 'Transaction'}
            extraPanelClassName={editing || refunding ? undefined : 'min-h-(--app-transaction-window-height)'}
            onClose={closeModal}
            onExitComplete={() => {
              applyPendingDeletion()
              pending.reset()
            }}
            onSubmit={handleSubmit}
            aside={
              isFilingCardBeside &&
              asideCard && (
                <motion.div key={reviewItem?.id} {...reviewSwap}>
                  {asideCard}
                </motion.div>
              )
            }
            bodyRef={formBodyRef}
            keepsToastClear={Boolean(reviewFooter)}
            footer={
              reviewFooter || (
                <TransactionModalFooter
                  level={level}
                  hideKeepOpen={refunding}
                  addLabel={refunding ? 'Add refund' : 'Add transaction'}
                  onRequestLinkedDelete={
                    linkedIds.length > 0 ? () => setLinkedDelete({ open: true, deleteLinked: false }) : null
                  }
                  editing={editing}
                  isPending={isPending || restoring}
                  readOnly={readOnly}
                  submitLoading={submitLoading}
                  submitBlockedReason={personReadOnlyReason ?? refusal.blockedReason}
                  deleteLoading={deleteLoading}
                  deleteDisabledReason={isPart ? PART_DELETE_REASON : null}
                  keepOpenAfterCreate={keepOpenAfterCreate}
                  onKeepOpenAfterCreateChange={setKeepOpenAfterCreate}
                  onCancel={closeModal}
                  onDelete={deleteTransaction}
                />
              )
            }
          >
            <motion.div key={reviewItem?.id} className="space-y-5" {...reviewSwap}>
              {!isFilingCardBeside && filingCard}
              {!isFilingCardBeside && sourceCardProps && <TransactionBankSourcePanel {...sourceCardProps} />}

              <TransactionTypeDirectionSection
                kind={form.kind}
                direction={form.direction}
                editing={editing}
                refunding={refunding}
                readOnly={readOnly}
                isDirectionLocked={isPart}
                directionHighlightKey={directionHighlightKey}
                onKindChange={applyKindChange}
                onDirectionChange={(value) => handleField('direction', value)}
              />

              <TransactionReferencesSection
                accountOptions={topAccountField.options}
                selectedArchivedAccountOption={topAccountField.selectedOption}
                accountValue={topAccountField.value}
                accountError={topAccountField.error}
                accountPlaceholder={accounts.length === 0 ? 'No accounts yet' : 'Select account…'}
                isAccountLocked={Boolean(reviewItem) || isPart}
                accountLockedReason={isPart ? PART_LOCKED_REASON : undefined}
                runningBalance={topAccountField.runningBalance}
                kind={form.kind}

                direction={form.direction}
                isSymmetricTransfer={form.symmetric_transfer}

                // The other account's bank sends its own side of a transfer, so a bank item never records both
                isTransferPairOffered={!editing && !reviewItem}
                counterpartyAccountOptions={secondAccountField.options}
                selectedArchivedCounterpartyAccountOption={secondAccountField.selectedOption}
                counterpartyAccountValue={secondAccountField.value}
                counterpartyAccountError={secondAccountField.error}
                counterpartyAccountRunningBalance={secondAccountField.runningBalance}
                merchantOptions={merchantField.merchantOptions}
                selectedMerchantOption={merchantField.selectedMerchantOption}
                merchantValue={form.merchant_id}
                merchantError={showError('merchant_id')}
                merchantSearch={merchantField.search}
                merchantSearchSettled={merchantField.searchSettled}
                merchantLoading={merchantField.showLoading}
                merchantLoadingText={merchantField.loadingText}
                merchantHideOptionsWhileLoading={merchantField.showInitialLoading}
                merchantHasMore={merchantField.hasMore}
                categoryOptions={categoryField.offeredCategoryOptions}
                categoryValue={form.category_id}
                categoryError={showError('category_id')}
                isBalanceAdjustmentCategory={categoryField.isBalanceAdjustmentCategory}
                accountHoldsValue={accountHoldsValue}
                creditRepaymentSteer={categoryField.creditRepaymentSteer}
                showMerchantDefaultCategoryAction={merchantField.showMerchantDefaultCategoryAction}
                merchantDefaultCategoryActionLabel={merchantField.merchantDefaultCategoryActionLabel}
                merchantDefaultCategoryPending={merchantField.merchantDefaultCategoryPending}
                tagOptions={tagField.tagOptions}
                tagsDisabled={!form.account_id}
                tagSearch={tagField.search}
                tagSearchSettled={tagField.searchSettled}
                tagLoading={tagField.showLoading}
                tagLoadingText={tagField.loadingText}
                tagHideOptionsWhileLoading={tagField.showInitialLoading}
                tagHasMore={tagField.hasMore}
                selectedTags={tagField.selectedTags}
                ruleLines={ruleLines}
                offersImportRulesLink={Boolean(reviewItem)}
                readOnly={readOnly}
                onAccountChange={topAccountField.onChange}
                onSymmetricTransferChange={accountField.handleSymmetricTransferChange}
                onCounterpartyAccountChange={secondAccountField.onChange}
                onMerchantChange={(merchantId) => {
                  merchantField.handleMerchantChange(merchantId)
                  giveMerchantToParts(merchantId)
                }}
                onMerchantSearchChange={merchantField.setSearch}
                onMerchantSearchCommit={merchantField.setActiveSearch}
                onMerchantLoadMore={merchantField.loadMore}
                onCreateMerchant={merchantModal.openModal}
                onMakeMerchantDefaultCategory={merchantField.handleMakeMerchantDefaultCategory}
                onCategoryChange={categoryField.handleCategoryChange}
                onCreateCategory={categoryModal.openModal}
                onTagChange={tagField.handleTagChange}
                onTagSearchChange={tagField.setSearch}
                onTagSearchCommit={tagField.setActiveSearch}
                onTagLoadMore={tagField.loadMore}
                onCreateTag={tagModal.openModal}
                onRemoveTag={tagField.handleRemoveTag}
                isSplit={Boolean(form.parts)}
              />

              {/* The refunds share a wrapper with Details, so the space above them closes with them */}
              <div>
                <TransactionDetailsSection
                  date={form.date}
                  dateError={suppliedDaysError ? undefined : showError('date')}
                  suppliedDaysError={suppliedDaysError}
                  isDateDisabled={(iso) => isAfterValueDates(iso) || (suppliedDays.isDateDisabled?.(iso) ?? false)}
                  getDateDisabledReason={(iso) =>
                    isAfterValueDates(iso)
                      ? VALUE_DATE_AFTER_TODAY_MESSAGE
                      : (suppliedDays.getDateDisabledReason?.(iso) ?? null)
                  }
                  currencyOptions={currencyOptions}
                  currencyValue={form.currency}
                  currencyPlaceholder={currencyState === 'loading' ? CURRENCY_LIST_LOADING : 'Select…'}
                  selectedCurrencySymbol={selectedCurrencySymbol}
                  currencyExponent={selectedCurrencyExponent}
                  isAmountLocked={isAmountLocked}
                  isPartLocked={isPart}
                  startsOnAmount={Boolean(reviewItem) && initialForm.amount === ''}
                  currencyState={currencyState}
                  amount={form.amount}
                  amountError={showError('amount')}
                  notes={form.notes}
                  notesError={showError('notes')}
                  readOnly={readOnly}
                  onDateChange={(value) => handleField('date', value)}
                  onDateBlur={() => refusal.touch('date')}
                  onAmountChange={handleAmountChange}
                  onAmountBlur={() => refusal.touch('amount')}
                  onNotesChange={(value) => handleField('notes', value)}
                  onNotesBlur={() => refusal.touch('notes')}
                  dateCaption={renderBankValueCaption('date')}
                  amountCaption={renderBankValueCaption('amount')}
                  amountNote={
                    reviewItem && reviewCurrency
                      ? getReviewAmountNote(reviewItem.bank, reviewCurrency)
                      : isPart
                        ? PART_LOCKED_REASON
                        : null
                  }
                  amountNoteSpansRow={!reviewItem && isPart}
                  split={splitField}
                />

                {liveTransaction && (
                  <TransactionModalLinkedRefundsSection
                    transaction={liveTransaction}
                    readOnly={readOnly}
                    disabled={isPending}
                    isSplit={Boolean(form.parts)}
                    canLinkRefund={canOfferRefund}
                    canLinkExpense={canLinkExpense}
                    pending={pending}
                    refundRoom={refundRoom}
                  />
                )}
              </div>

              <FormError id={submitErrorId} message={submitError} title={submitErrorTitle} />
            </motion.div>
          </ModalTitledPanel>
        </DateStepHighlightContext.Provider>
      </ShortcutHintsVisibleContext.Provider>
      <TransactionModalLinkedDeleteConfirm
        open={open && linkedDelete.open}
        linkedCount={linkedIds.length}
        deleteLinked={linkedDelete.deleteLinked}
        onDeleteLinkedChange={(deleteLinked) => setLinkedDelete((state) => ({ ...state, deleteLinked }))}
        error={submitError || null}
        isDeleting={deleteLoading}
        onConfirm={() => {
          void deleteTransaction(linkedDelete.deleteLinked).then((deleted) => {
            if (deleted) setLinkedDelete((state) => ({ ...state, open: false }))
          })
        }}
        onCancel={() => {
          setSubmitError('')
          setSubmitErrorTitle('')
          setLinkedDelete((state) => ({ ...state, open: false }))
        }}
      />
      {canOfferRefund && transaction && (
        <CreateTransactionModal
          key={refundModal.key}
          open={open && refundModal.open}
          onClose={() => setRefundModal((state) => ({ ...state, open: false }))}
          refundOf={transaction}
          onStageRefund={pending.addRefund}
          refundRoom={refundRoom}
        />
      )}
      <TransactionReferenceCreationModals
        parentOpen={open}
        merchantModalKey={merchantModal.remountKey}
        merchantOpen={merchantModal.open}
        merchantInitialName={merchantModal.name}
        merchantCategoryOptions={merchantField.merchantDefaultCategoryOptions}
        onCloseMerchant={merchantModal.closeModal}
        onMerchantCreated={(merchant) => {
          merchantField.handleMerchantCreated(merchant)
          giveMerchantToParts(merchant.id)
        }}
        categoryModalKey={categoryModal.remountKey}
        categoryOpen={categoryModal.open}
        categoryInitialName={categoryModal.name}
        categoryInitialKind={form.kind}
        onCloseCategory={categoryModal.closeModal}
        onCategoryCreated={form.parts ? giveCategoryToPart : categoryField.handleCategoryCreated}
        tagModalKey={tagModal.remountKey}
        tagOpen={tagModal.open}
        tagInitialName={tagModal.name}
        tagGroupId={selectedAccount?.group_id ?? null}
        onCloseTag={tagModal.closeModal}
        onTagCreated={tagField.handleTagCreated}
      />
    </TransactionModalIdSuffix.Provider>
  )
}
