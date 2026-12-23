import { useState, type FormEvent } from 'react'
import { Landmark } from 'lucide-react'
import { useUpdateAccountValue, type Account } from '@/api/accounts'
import { ModalFormFooter } from '@/components/modal/FormFooter'
import { ModalTitledPanel } from '@/components/modal/TitledPanel'
import { useMoneyFormatters } from '@/hooks/useMoneyFormatters'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import { useRefusedSubmit } from '@/hooks/useRefusedSubmit'
import { BalanceField } from '@/pages/accounts/components/balance-field/BalanceField'
import { useBalanceText } from '@/pages/accounts/components/balance-field/useBalanceText'
import {
  getInitialValueText,
  getUpdateValueProblems,
  UPDATE_VALUE_CONTROL_IDS,
  UPDATE_VALUE_ERROR_ID,
  UPDATE_VALUE_FIELDS,
  UPDATE_VALUE_INPUT_ID,
} from '@/pages/accounts/detail/components/update-value/updateValue'
import { getSaveFailureMessage } from '@/utils/createFailure'
import { getCurrencyExponent, toMinorUnits } from '@/utils/moneyInput'

// Sending the same value again records nothing more, so a save that may have landed is safe to repeat
const CONNECTION_LOST_MESSAGE = "Oops, the connection was lost. Please press Update once you're back online."

type UpdateValueModalProps = {
  open: boolean
  account: Account
  onClose: () => void
}

/**
 * Sets what a property or vehicle account is worth today, starting from its current value. The server
 * records the difference as a balance adjustment
 *
 * The page gives it a new key each time it opens, so the field starts from the value the page then shows
 */
export function UpdateValueModal({ open, account, onClose }: UpdateValueModalProps) {
  const { currencies } = useMoneyFormatters()
  const readOnlyReason = useReadOnlyReason()
  const updateValue = useUpdateAccountValue()
  const exponent = getCurrencyExponent(currencies, account.currency)
  const [submitError, setSubmitError] = useState<string | null>(null)

  // Held as the dialogue opened, or a save would turn the text into the current value and mark it while the
  // dialogue closes
  const [openingValue] = useState(account.current_balance)
  const [initialText] = useState(() => getInitialValueText(openingValue, exponent))
  const value = useBalanceText(initialText)

  const problems = getUpdateValueProblems(value.typedMinus, value.text, openingValue, exponent)
  const refusal = useRefusedSubmit(problems, UPDATE_VALUE_FIELDS, UPDATE_VALUE_CONTROL_IDS)

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (readOnlyReason !== null || updateValue.isPending || !refusal.guard()) return

    const amount = toMinorUnits(value.text, exponent)
    if (amount === null) return

    setSubmitError(null)
    updateValue.mutate(
      { accountId: account.id, value: amount },
      {
        onSuccess: onClose,
        onError: (error) => setSubmitError(getSaveFailureMessage(error, CONNECTION_LOST_MESSAGE)),
      },
    )
  }

  return (
    <ModalTitledPanel
      open={open}
      onClose={onClose}
      onSubmit={handleSubmit}
      titleId="update-value-title"
      title="Update value"
      eyebrow={account.name}
      RailIcon={Landmark}
      railLabel="Account"
      closeDisabled={updateValue.isPending}
      footer={
        <ModalFormFooter
          submitLabel="Update"
          submitDisabled={updateValue.isPending}
          submitReason={readOnlyReason}
          submitBlockedReason={refusal.blockedReason}
          submitWidthClassName="w-full sm:w-32"
          error={submitError}
          onCancel={onClose}
        />
      }
    >
      <div className="pb-2">
        <BalanceField
          id={UPDATE_VALUE_INPUT_ID}
          errorId={UPDATE_VALUE_ERROR_ID}
          label="Current value"
          account={account}
          text={value.text}
          // A refused minus never reaches the field, so its message shows at once
          error={value.typedMinus ? problems.value : refusal.errors.value}
          disabled={updateValue.isPending}
          hint="The difference is recorded as a balance adjustment dated today."
          onChange={(text, typed) => {
            value.change(text, typed)
            setSubmitError(null)
          }}
          onKeyDown={value.handleKeyDown}
          onBlur={() => {
            // Passing through the field without a change is no mistake to mark
            if (value.text !== initialText) refusal.touch('value')
          }}
        />
      </div>
    </ModalTitledPanel>
  )
}
