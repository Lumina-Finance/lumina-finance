import { AnimatePresence, motion } from 'motion/react'
import { Tag as TagIcon, X } from 'lucide-react'
import CreateModalFieldLabelRow from '@/components/create-modal/FieldLabelRow'
import CreateModalSectionFrame from '@/components/create-modal/SectionFrame'
import Dropdown, { type DropdownOption } from '@/components/dropdown/Dropdown'
import { AppSlotMachineText } from '@/components/display/SlotMachineText'
import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'
import { HintButton } from '@/components/tooltips/HintButton'
import PartsBox from '@/components/transactions/transaction-modal/controls/PartsBox'
import type { TransactionPartForm } from '@/components/transactions/transaction-modal/types'
import { EASE } from '@/components/transactions/transaction-modal/constants'
import { useTransactionModalIds } from '@/components/transactions/transaction-modal/ids'
import CreditRepaymentNotice from '@/components/transactions/transaction-modal/controls/CreditRepaymentNotice'
import ImportRulesLink from '@/components/transactions/transaction-modal/controls/ImportRulesLink'
import RuleFillLine from '@/components/transactions/transaction-modal/controls/RuleFillLine'
import TransferCashFlowNotice from '@/components/transactions/transaction-modal/controls/TransferCashFlowNotice'
import type { RuleFillLines } from '@/components/transactions/transaction-modal/utils/ruleFill'
import ShortcutHint from '@/components/transactions/transaction-modal/controls/ShortcutHint'
import ShortcutHints from '@/components/transactions/transaction-modal/controls/ShortcutHints'
import { getAriaFieldShortcut } from '@/components/transactions/transaction-modal/utils/shortcuts'
import type { CreditRepaymentSteer } from '@/components/transactions/transaction-modal/utils/creditRepayment'
import { doesTransferRecordCounterpartyAccount } from '@/utils/transfers'
import type { TransactionDirection, TransactionModalKind } from '@/components/transactions/transaction-modal/types'
import { useMoneyFormatters } from '@/hooks/useMoneyFormatters'
import { getFieldLabelId } from '@/utils/fieldLabel'

// Why a bank item's account can't be changed
const LOCKED_ACCOUNT_REASON = 'A bank item stays in the account whose bank sent it'

type SelectedTransactionTag = {
  id: string
  name: string
}

interface TransactionReferencesSectionProps {
  accountOptions: DropdownOption[]
  selectedArchivedAccountOption?: DropdownOption
  accountValue: string
  accountError?: string | false
  accountPlaceholder: string

  // Holds the account where it is, for a bank item. The item belongs to the account whose feed it came from
  isAccountLocked: boolean

  // Why the account is held, when the reason isn't a bank item's
  accountLockedReason?: string

  // Set while the account's problem is the long refusal to move a bank item. That refusal wraps beside the whole label
  isAccountErrorLong: boolean
  runningBalance?: { amount: number; currency: string }

  // Set instead of the one above when a paired transfer puts the recorded account in the second slot
  counterpartyAccountRunningBalance?: { amount: number; currency: string }
  kind: TransactionModalKind

  // Whether the amount is leaving (debit) or entering (credit) the recorded account, used to
  // label the counterparty-account field as money going out or coming in
  direction: TransactionDirection

  isSymmetricTransfer: boolean

  // Whether to offer the checkbox at all. It asks for a second transaction to be created, which is
  // only something a new transfer can do, so an existing one is not shown it
  isTransferPairOffered: boolean

  // Every account plus the "outside this app" entry, for the field recording where a transfer's
  // counterparty account sits
  counterpartyAccountOptions: DropdownOption[]

  // The recorded account when it has since been archived, which keeps it off the list above
  selectedArchivedCounterpartyAccountOption?: DropdownOption
  counterpartyAccountValue: string
  counterpartyAccountError?: string | false
  merchantOptions: DropdownOption[]
  selectedMerchantOption?: DropdownOption
  merchantValue: string
  merchantError?: string | false
  merchantSearch: string
  merchantSearchSettled: boolean
  merchantLoading: boolean
  merchantLoadingText: string
  merchantHideOptionsWhileLoading: boolean
  merchantHasMore: boolean
  categoryOptions: DropdownOption[]
  categoryValue: string
  categoryError?: string | false

  // True when the chosen category is a balance adjustment, which is excluded from cash flow
  isBalanceAdjustmentCategory: boolean

  // Whether to ask the user to check that a payment filed under Debt Payment is really an expense,
  // and which category the offered switch sets
  creditRepaymentSteer: CreditRepaymentSteer
  showMerchantDefaultCategoryAction: boolean
  merchantDefaultCategoryActionLabel: string
  merchantDefaultCategoryPending: boolean
  tagOptions: DropdownOption[]
  tagsDisabled: boolean
  tagSearch: string
  tagSearchSettled: boolean
  tagLoading: boolean
  tagLoadingText: string
  tagHideOptionsWhileLoading: boolean
  tagHasMore: boolean
  selectedTags: SelectedTransactionTag[]

  /** The line beneath each field an import rule filled in or couldn't, only for a bank item under review */
  ruleLines?: RuleFillLines

  /** Whether the form is a bank item's. Only then is the way to Import rules in Settings offered */
  offersImportRulesLink?: boolean
  readOnly: boolean
  onAccountChange: (value: string) => void
  onSymmetricTransferChange: (value: boolean) => void
  onCounterpartyAccountChange: (value: string) => void
  onMerchantChange: (value: string) => void
  onMerchantSearchChange: (value: string) => void
  onMerchantSearchCommit: (value: string) => void
  onMerchantLoadMore: () => void
  onCreateMerchant: (name: string) => void
  onMakeMerchantDefaultCategory: () => void
  onCategoryChange: (value: string) => void
  onCreateCategory: (name: string) => void
  onTagChange: (value: string) => void
  onTagSearchChange: (value: string) => void
  onTagSearchCommit: (value: string) => void
  onTagLoadMore: () => void
  onCreateTag: (name: string) => void
  onRemoveTag: (tagId: string) => void

  /**
   * The transaction's split, absent where the form can't split, such as a part's own window or a bank
   * item under review. While its parts are set, the parts box takes the place of Category and Tags
   */
  split?: SplitFieldProps
}

/** What the Category field's Split link and the parts box in its place need */
export type SplitFieldProps = {
  parts: TransactionPartForm[] | null

  // Why the Split link is greyed out, or undefined when the transaction can be split
  blockedReason?: string
  partCategoryOptions: DropdownOption[]
  currencySymbol?: string
  currencyExponent: number
  error?: string | false
  remainderText: string | null
  onSplit: () => void
  onPartChange: (key: string, change: Partial<TransactionPartForm>) => void
  onAddPart: () => void
  onRemovePart: (key: string) => void
  onRemoveSplit: () => void
}

/**
 * Shows what the account's balance becomes once the transaction is added, under whichever of the
 * two account dropdowns is currently holding that account
 */
function RunningBalanceRow({ runningBalance }: { runningBalance?: { amount: number; currency: string } }) {
  const { formatCurrency } = useMoneyFormatters()

  return (
    <AnimatePresence initial={false}>
      {runningBalance && (
        <motion.div
          key="running-balance"
          className="overflow-hidden"
          initial={{ height: 0, opacity: 0, y: -3 }}
          animate={{ height: 'auto', opacity: 1, y: 0 }}
          exit={{ height: 0, opacity: 0, y: -3 }}
          transition={{ duration: 0.2, ease: EASE }}
          aria-live="polite"
        >
          <div className="flex items-center justify-between gap-3 px-0.5 pt-2 text-xs">
            <span className="font-medium" style={{ color: 'var(--app-text-muted)' }}>
              Running balance
            </span>
            <span className="font-financial text-sm font-semibold" style={{ color: 'var(--app-text)' }}>
              {formatCurrency(runningBalance.amount, runningBalance.currency)}
            </span>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/**
 * Renders account, merchant, category, and tag reference controls for the transaction form
 */
export default function TransactionReferencesSection({
  accountOptions,
  selectedArchivedAccountOption,
  accountValue,
  accountError,
  accountPlaceholder,
  isAccountLocked,
  accountLockedReason = LOCKED_ACCOUNT_REASON,
  isAccountErrorLong,
  runningBalance,
  counterpartyAccountRunningBalance,
  kind,
  direction,
  isSymmetricTransfer,
  isTransferPairOffered,
  counterpartyAccountOptions,
  selectedArchivedCounterpartyAccountOption,
  counterpartyAccountValue,
  counterpartyAccountError,
  merchantOptions,
  selectedMerchantOption,
  merchantValue,
  merchantError,
  merchantSearch,
  merchantSearchSettled,
  merchantLoading,
  merchantLoadingText,
  merchantHideOptionsWhileLoading,
  merchantHasMore,
  categoryOptions,
  categoryValue,
  categoryError,
  isBalanceAdjustmentCategory,
  creditRepaymentSteer,
  showMerchantDefaultCategoryAction,
  merchantDefaultCategoryActionLabel,
  merchantDefaultCategoryPending,
  tagOptions,
  tagsDisabled,
  tagSearch,
  tagSearchSettled,
  tagLoading,
  tagLoadingText,
  tagHideOptionsWhileLoading,
  tagHasMore,
  selectedTags,
  ruleLines,
  offersImportRulesLink = false,
  readOnly,
  onAccountChange,
  onSymmetricTransferChange,
  onCounterpartyAccountChange,
  onMerchantChange,
  onMerchantSearchChange,
  onMerchantSearchCommit,
  onMerchantLoadMore,
  onCreateMerchant,
  onMakeMerchantDefaultCategory,
  onCategoryChange,
  onCreateCategory,
  onTagChange,
  onTagSearchChange,
  onTagSearchCommit,
  onTagLoadMore,
  onCreateTag,
  onRemoveTag,
  split,
}: TransactionReferencesSectionProps) {
  // Named as the constants were, so each field reads the id this modal gives it
  const TRANSACTION_MODAL_FIELD_IDS = useTransactionModalIds()
  const TRANSACTION_MODAL_ERROR_IDS = TRANSACTION_MODAL_FIELD_IDS.errors
  // Every transfer-kind category except Balance Adjustment records which counterparty account the
  // money touched
  const recordsCounterpartyAccount = doesTransferRecordCounterpartyAccount(kind, isBalanceAdjustmentCategory)

  // An account archived since this transfer was recorded is off the list, so the field is held at what
  // it already says rather than letting one change strand the answer somewhere it can never be put back
  const counterpartyAccountLocked = readOnly || Boolean(selectedArchivedCounterpartyAccountOption)

  // Goes through the same handler the dropdown does, so the switch behaves exactly as picking the
  // category by hand. Left undefined where no switch is offered, which is what hides the button
  const switchTargetId = creditRepaymentSteer.switchTargetId
  const useCreditCardPayment = switchTargetId ? () => onCategoryChange(switchTargetId) : undefined

  // Ticking the checkbox writes a transaction in both accounts, so neither one is the single account
  // it was recorded in. The two fields then read source first, which is why the one below says the
  // money went to it whatever the direction toggle is set to
  const accountLabel =
    kind === 'transfer' && isSymmetricTransfer ? 'From account' : recordsCounterpartyAccount ? 'Recorded in' : 'Account'

  return (
    <CreateModalSectionFrame step="02" title="Source/Destination">
      {/* A bank item's account is held with its reason. Focus would open the reason over the form */}
      <div data-modal-skip-initial-focus={isAccountLocked || undefined}>
        <CreateModalFieldLabelRow
          htmlFor={TRANSACTION_MODAL_FIELD_IDS.account}
          label={accountLabel}
          accessory={
            !readOnly && (
              <ShortcutHints>
                <ShortcutHint field="account" />
              </ShortcutHints>
            )
          }
          error={accountError}
          errorId={TRANSACTION_MODAL_ERROR_IDS.account_id}
          keepsLabelWhole={isAccountErrorLong}
        />
        <Dropdown
          id={TRANSACTION_MODAL_FIELD_IDS.account}
          testId="transaction-account"
          options={accountOptions}
          selectedOption={selectedArchivedAccountOption}
          value={accountValue}
          onChange={onAccountChange}
          hasError={!!accountError}
          describedBy={accountError ? TRANSACTION_MODAL_ERROR_IDS.account_id : undefined}
          labelledBy={getFieldLabelId(TRANSACTION_MODAL_FIELD_IDS.account)}
          keyShortcuts={getAriaFieldShortcut('account')}
          placeholder={accountPlaceholder}
          searchable
          searchPlaceholder="Search accounts…"
          disabled={readOnly || isAccountLocked}
          disabledReason={isAccountLocked ? accountLockedReason : undefined}
        />
        <RunningBalanceRow runningBalance={runningBalance} />

        <AnimatePresence initial={false}>
          {recordsCounterpartyAccount && (
            <motion.div
              key="symmetric-transfer"
              className="overflow-hidden"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ height: { duration: 0.2, ease: EASE }, opacity: { duration: 0.14, ease: 'linear' } }}
            >
              <div className="pt-3">
                <CreateModalFieldLabelRow
                  htmlFor={TRANSACTION_MODAL_FIELD_IDS.counterpartyAccount}
                  label={
                    <>
                      {/* Only the part that changes rolls, so "Money" stays put rather than
                          re-animating every character on a direction switch */}
                      Money{' '}
                      <AppSlotMachineText
                        text={isSymmetricTransfer || direction === 'debit' ? 'went to' : 'came from'}
                        reserveText="came from"
                      />
                    </>
                  }
                  accessory={
                    !counterpartyAccountLocked && (
                      <ShortcutHints>
                        <ShortcutHint field="counterpartyAccount" />
                      </ShortcutHints>
                    )
                  }
                  error={counterpartyAccountError}
                  errorId={TRANSACTION_MODAL_ERROR_IDS.counterparty_account_id}
                />
                <Dropdown
                  id={TRANSACTION_MODAL_FIELD_IDS.counterpartyAccount}
                  testId="transaction-counterparty-account"
                  options={counterpartyAccountOptions}
                  selectedOption={selectedArchivedCounterpartyAccountOption}
                  value={counterpartyAccountValue}
                  onChange={onCounterpartyAccountChange}
                  hasError={!!counterpartyAccountError}
                  describedBy={
                    counterpartyAccountError ? TRANSACTION_MODAL_ERROR_IDS.counterparty_account_id : undefined
                  }
                  labelledBy={getFieldLabelId(TRANSACTION_MODAL_FIELD_IDS.counterpartyAccount)}
                  keyShortcuts={getAriaFieldShortcut('counterpartyAccount')}
                  placeholder="Select account…"
                  searchable
                  searchPlaceholder="Search accounts…"
                  disabled={counterpartyAccountLocked}
                />
                <RunningBalanceRow runningBalance={counterpartyAccountRunningBalance} />
                <AnimatePresence initial={false}>
                  {/* Ticking the checkbox below does create one there, and its own description says
                      so, so this would contradict it. The padding sits inside the collapsing element
                      so it goes with the text rather than holding the gap open after it leaves */}
                  {!isSymmetricTransfer && (
                    <motion.div
                      key="counterparty-account-note"
                      className="overflow-hidden"
                      initial={{ height: 0, opacity: 0, y: -3 }}
                      animate={{ height: 'auto', opacity: 1, y: 0 }}
                      exit={{ height: 0, opacity: 0, y: -3 }}
                      transition={{ duration: 0.2, ease: EASE }}
                    >
                      <p className="pt-2 text-xs" style={{ color: 'var(--app-text-muted)' }}>
                        Records the fact only, creating no transaction in that account
                      </p>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              {isTransferPairOffered && (
                <div className="pt-3">
                  <label
                    htmlFor={TRANSACTION_MODAL_FIELD_IDS.symmetricTransfer}
                    className="flex cursor-pointer items-start gap-3 rounded-xl px-1 py-1"
                  >
                    <input
                      id={TRANSACTION_MODAL_FIELD_IDS.symmetricTransfer}
                      type="checkbox"
                      checked={isSymmetricTransfer}
                      onChange={(event) => onSymmetricTransferChange(event.target.checked)}
                      disabled={readOnly}
                      className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer disabled:cursor-not-allowed"
                      style={{ accentColor: 'var(--app-accent)' }}
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium" style={{ color: 'var(--app-text)' }}>
                        Record in both accounts
                      </span>
                      <span className="block text-xs" style={{ color: 'var(--app-text-muted)' }}>
                        Also create the matching entry in the receiving account
                      </span>
                    </span>
                  </label>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <div>
        <CreateModalFieldLabelRow
          htmlFor={TRANSACTION_MODAL_FIELD_IDS.merchant}
          label="Merchant"
          accessory={
            !readOnly && (
              <ShortcutHints>
                <ShortcutHint field="merchant" />
              </ShortcutHints>
            )
          }
          error={merchantError}
          errorId={TRANSACTION_MODAL_ERROR_IDS.merchant_id}
        />
        <Dropdown
          id={TRANSACTION_MODAL_FIELD_IDS.merchant}
          options={merchantOptions}
          selectedOption={selectedMerchantOption}
          value={merchantValue}
          onChange={onMerchantChange}
          hasError={!!merchantError}
          describedBy={merchantError ? TRANSACTION_MODAL_ERROR_IDS.merchant_id : undefined}
          labelledBy={getFieldLabelId(TRANSACTION_MODAL_FIELD_IDS.merchant)}
          keyShortcuts={getAriaFieldShortcut('merchant')}
          placeholder="Select or type to create…"
          searchable
          searchPlaceholder="Search merchants…"
          searchValue={merchantSearch}
          onSearchChange={onMerchantSearchChange}
          onSearchCommit={onMerchantSearchCommit}
          filterOptions={false}
          isLoading={merchantLoading}
          loadingText={merchantLoadingText}
          loadingMinMs={0}
          hideOptionsWhileLoading={merchantHideOptionsWhileLoading}
          autoHighlightFirstOption
          selectHighlightedOnSearchEnter={merchantSearchSettled}
          hasMore={merchantHasMore}
          onLoadMore={onMerchantLoadMore}
          onCreateNew={readOnly ? undefined : onCreateMerchant}
          createNewLabel={readOnly ? undefined : (query) => (query ? `Create merchant "${query}"` : 'Create merchant')}
          disabled={readOnly}
        />
        <RuleFillLine line={ruleLines?.merchant ?? null} />
      </div>

      {split?.parts ? (
        <div>
          <CreateModalFieldLabelRow label="Parts" error={split.error} errorId={undefined} />
          <PartsBox
            parts={split.parts}
            categoryOptions={split.partCategoryOptions}
            currencySymbol={split.currencySymbol}
            currencyExponent={split.currencyExponent}
            error={split.error}
            remainderText={split.remainderText}
            readOnly={readOnly}
            onPartChange={split.onPartChange}
            onAddPart={split.onAddPart}
            onRemovePart={split.onRemovePart}
            onRemoveSplit={split.onRemoveSplit}
            onCreateCategory={onCreateCategory}
          />
        </div>
      ) : (
        <>
          <div>
            <CreateModalFieldLabelRow
              htmlFor={TRANSACTION_MODAL_FIELD_IDS.category}
              label="Category"
              // The Split transaction link alone sits beside the label on a phone, so the field holds still when a
              // message takes its place. The longer link making the merchant's default category stacks under the
              // label, at its full width, and moves the field as it comes and goes, as it does on every field. There
              // both links stand 44px tall on a phone, so a tap on either one never lands on the field below
              keepsActionBeside={!showMerchantDefaultCategoryAction && Boolean(split) && !readOnly}
              accessory={
                !readOnly && (
                  <ShortcutHints>
                    <ShortcutHint field="category" />
                  </ShortcutHints>
                )
              }
              error={categoryError}
              errorId={TRANSACTION_MODAL_ERROR_IDS.category_id}
              action={
                (showMerchantDefaultCategoryAction || (split && !readOnly)) && (
                  <span className="flex min-w-0 max-w-full items-center gap-3 sm:justify-end">
                    {showMerchantDefaultCategoryAction && (
                      <HintButton
                        className="block h-5 min-w-0 max-w-full truncate text-left text-xs font-medium leading-5 underline transition-control [background-origin:content-box] disabled:cursor-not-allowed disabled:opacity-60 max-sm:h-11 max-sm:py-3 sm:text-right"
                        style={{ color: 'var(--app-accent)' }}
                        hint={merchantDefaultCategoryActionLabel}
                        disabled={merchantDefaultCategoryPending || readOnly}
                        onClick={onMakeMerchantDefaultCategory}
                      >
                        {merchantDefaultCategoryActionLabel}
                      </HintButton>
                    )}
                    {split && !readOnly && (
                      <DisabledReasonButton
                        type="button"
                        // The underline is drawn from the content box, so the padding that makes the tap 44px tall doesn't move it
                        className={`app-phone-tap-area h-5 shrink-0 text-xs font-medium leading-5 underline transition-control [background-origin:content-box] ${showMerchantDefaultCategoryAction ? 'max-sm:h-11 max-sm:py-3' : ''}`}
                        style={{ color: 'var(--app-accent)' }}
                        hint="You can give each part of this transaction its own category"
                        disabledReason={split.blockedReason}
                        onClick={split.onSplit}
                        data-testid="split-transaction"
                      >
                        Split transaction
                      </DisabledReasonButton>
                    )}
                  </span>
                )
              }
            />
            <Dropdown
              id={TRANSACTION_MODAL_FIELD_IDS.category}
              options={categoryOptions}
              value={categoryValue}
              onChange={onCategoryChange}
              hasError={!!categoryError}
              describedBy={categoryError ? TRANSACTION_MODAL_ERROR_IDS.category_id : undefined}
              labelledBy={getFieldLabelId(TRANSACTION_MODAL_FIELD_IDS.category)}
              keyShortcuts={getAriaFieldShortcut('category')}
              placeholder="Select category…"
              searchable
              searchPlaceholder="Search categories…"
              onCreateNew={readOnly ? undefined : onCreateCategory}
              createNewLabel={
                readOnly ? undefined : (query) => (query ? `Create category "${query}"` : 'Create category')
              }
              disabled={readOnly}
            />
            <RuleFillLine line={ruleLines?.category ?? null} />
            <TransferCashFlowNotice show={isBalanceAdjustmentCategory} />
            <CreditRepaymentNotice show={creditRepaymentSteer.show} onUseCreditCardPayment={useCreditCardPayment} />
          </div>

          <div>
            <CreateModalFieldLabelRow
              htmlFor={TRANSACTION_MODAL_FIELD_IDS.tags}
              label="Tags"
              accessory={
                !readOnly && (
                  <ShortcutHints>
                    <ShortcutHint field="tags" />
                  </ShortcutHints>
                )
              }
            />
            <Dropdown
              id={TRANSACTION_MODAL_FIELD_IDS.tags}
              options={tagOptions}
              value=""
              onChange={onTagChange}
              labelledBy={getFieldLabelId(TRANSACTION_MODAL_FIELD_IDS.tags)}
              keyShortcuts={getAriaFieldShortcut('tags')}
              placeholder={tagsDisabled ? 'Select an account first' : 'Add tags…'}
              searchable
              searchPlaceholder="Search tags…"
              searchValue={tagSearch}
              onSearchChange={onTagSearchChange}
              onSearchCommit={onTagSearchCommit}
              filterOptions={false}
              isLoading={tagLoading}
              loadingText={tagLoadingText}
              loadingMinMs={0}
              hideOptionsWhileLoading={tagHideOptionsWhileLoading}
              autoHighlightFirstOption
              selectHighlightedOnSearchEnter={tagSearchSettled}
              hasMore={tagHasMore}
              onLoadMore={onTagLoadMore}
              onCreateNew={readOnly ? undefined : onCreateTag}
              createNewLabel={readOnly ? undefined : (query) => (query ? `Create tag "${query}"` : 'Create tag')}
              disabled={tagsDisabled || readOnly}
              disabledReason={tagsDisabled && !readOnly ? 'Select an account first' : undefined}
            />
            <AnimatePresence initial={false}>
              {selectedTags.length > 0 && (
                <motion.div
                  key="selected-tags"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.22, ease: EASE }}
                  style={{ overflow: 'hidden' }}
                >
                  <motion.div
                    layout
                    className="mt-2 flex flex-wrap gap-2"
                    transition={{ layout: { duration: 0.22, ease: EASE } }}
                  >
                    <AnimatePresence initial={false} mode="popLayout">
                      {selectedTags.map((tag) => (
                        <motion.button
                          layout
                          key={tag.id}
                          type="button"
                          onClick={() => {
                            if (!readOnly) onRemoveTag(tag.id)
                          }}
                          disabled={readOnly}
                          className="app-focus-inset inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-control enabled:hover:bg-[var(--app-accent-soft)] disabled:cursor-not-allowed"
                          style={{
                            background: 'var(--app-surface-soft)',
                            color: 'var(--app-text-muted)',
                            border: '1px solid var(--app-border)',
                            opacity: readOnly ? 0.65 : 1,
                          }}
                          initial={{ opacity: 0, scale: 0.96, y: -4 }}
                          animate={{ opacity: 1, scale: 1, y: 0 }}
                          exit={{ opacity: 0, scale: 0.96, y: -4 }}
                          transition={{ duration: 0.18, ease: EASE }}
                          aria-label={`Remove ${tag.name}`}
                        >
                          <TagIcon size={13} aria-hidden className="shrink-0" />
                          <span className="min-w-0 truncate">{tag.name}</span>
                          {!readOnly && <X size={13} aria-hidden className="shrink-0" />}
                        </motion.button>
                      ))}
                    </AnimatePresence>
                  </motion.div>
                </motion.div>
              )}
            </AnimatePresence>
            <RuleFillLine line={ruleLines?.tags ?? null} />
          </div>
        </>
      )}

      {offersImportRulesLink && (
        <p className="text-xs">
          <ImportRulesLink />
        </p>
      )}
    </CreateModalSectionFrame>
  )
}
