import CategoryNoticeLine from '@/components/transactions/transaction-modal/controls/CategoryNoticeLine'

type TransferCashFlowNoticeProps = {
  show: boolean

  /** Whether the transaction sets what a property or vehicle is worth, rather than correcting a balance */
  setsValue: boolean
}

/**
 * Explains that balance adjustments never count toward cash flow and that a transfer is the right
 * way to record money actually moving between accounts, or, in a property or vehicle account, how
 * changing one affects the account's value
 */
export default function TransferCashFlowNotice({ show, setsValue }: TransferCashFlowNoticeProps) {
  return (
    <CategoryNoticeLine show={show}>
      {setsValue ? (
        <span>This sets the account&apos;s value on this date. Later values stay the same.</span>
      ) : (
        <span>
          A balance adjustment only corrects an account&apos;s balance, so it is left out of cash flow. Pick a regular
          transfer category if money actually moved.
        </span>
      )}
    </CategoryNoticeLine>
  )
}
