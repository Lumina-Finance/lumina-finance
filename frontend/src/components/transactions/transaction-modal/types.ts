import type { BankReviewItem } from '@/api/bank-sync'
import type { Transaction, TransactionDirection } from '@/api/transactions'
import type { PendingRefund } from '@/components/transactions/transaction-modal/hooks/usePendingLinks'

export type TransactionModalKind = 'expense' | 'income' | 'transfer'

export type { TransactionDirection }

export interface TransactionFormValues {
  kind: TransactionModalKind
  direction: TransactionDirection
  account_id: string
  category_id: string
  merchant_id: string
  amount: string
  currency: string
  notes: string
  date: string
  tag_ids: string[]

  // When set on a transfer, the same amount is recorded in both accounts as two independent rows.
  // The account it is recorded in is the one below, which doubles as the receiving account
  symmetric_transfer: boolean

  // Where the counterparty account of a transfer sits: an account id, the "outside this app"
  // sentinel, or empty when not yet answered. Ignored for every category except a transfer that
  // is not Balance Adjustment
  counterparty_account_id: string

  // The parts the transaction is split into, in order, or null when it isn't split. While split, the
  // parts carry the categories and tags, and the merchant chosen above goes to every part
  parts?: TransactionPartForm[] | null
}

/** One part of a split as its row in the edit window holds it */
export interface TransactionPartForm {
  // Tells the rows apart while they are added and taken away, never sent
  key: string

  // The saved part's id, absent on a part added in this window
  id?: string
  category_id: string
  merchant_id: string

  // Unsigned, as the transaction's own amount is. The transaction's direction signs it on save
  amount: string
  notes: string
  tag_ids: string[]
}

export interface TransactionFormFieldErrors {
  account_id?: string
  category_id?: string
  merchant_id?: string
  amount?: string
  currency?: string
  date?: string
  counterparty_account_id?: string
  notes?: string
  parts?: string
}

export interface CreateTransactionModalProps {
  open: boolean
  onClose: () => void

  /** When set, the modal opens in edit mode for this transaction */
  transaction?: Transaction

  /**
   * Opens a new transaction prefilled as the refund of this expense, pointing the other way. Saving
   * it links the two. Ignored when `transaction` is set
   */
  refundOf?: Transaction

  /**
   * Holds a refund made here for the edit window it was opened from, which creates and links it when
   * it is saved, in place of this window saving it. Used with `refundOf`
   */
  onStageRefund?: (refund: PendingRefund) => void

  /** What is left to refund of `refundOf` in its currency, so a refund past it is refused here */
  refundRoom?: number

  /** Pre-selects this account in create mode, such as from an account page */
  defaultAccountId?: string

  /** Pre-selects this currency in create mode, usually from the default account */
  defaultCurrency?: string

  /** Opens an existing transaction for viewing without allowing changes */
  readOnly?: boolean

  /** Opens the modal to review this new bank item. Add to ledger takes it into the ledger */
  reviewItem?: BankReviewItem

  /**
   * Called once the review item is added or dismissed while the modal is open, with whether the user
   * asked to go on to the next one. The caller then shows that item or closes the modal
   */
  onReviewDecided?: (openNext: boolean) => void
}
