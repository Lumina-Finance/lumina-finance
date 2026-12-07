import { useId } from 'react'
import { useSetBankReportsOwedAsPositive } from '@/api/bank-sync'
import { Switch } from '@/components/forms/Switch'
import IconTooltip from '@/components/tooltips/IconTooltip'
import { useDisabledReason } from '@/hooks/useDisabledReason'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import { useToast } from '@/hooks/useToast'
import { getSaveFailureMessage } from '@/utils/createFailure'
import { getDisabledReasonProps } from '@/utils/disabledReasonControl'

const SAVE_FAILED_MESSAGE = "Couldn't save this setting. Please try again"

type BalanceSignProps = {
  accountId: string
  checked: boolean
}

/**
 * Lets the user mark a linked credit card's bank as one that reports what is owed as a positive
 * balance. The ledger keeps it negative. It is a small switch inside the balance panel, on the caption's
 * line on wider screens and in a row of its own under a hairline on phones, label and info icon at the
 * left and the switch at the right, so the panel stays one object. The icon sits beside the label rather than in it, so it stays out of the switch's name and a
 * press on it or its panel never turns the switch, and its panel opens below the card, over none of the
 * balances it explains. The change saves at once, as the Bank link section's other actions do, and the balances above it
 * follow the answer. While it saves the switch holds still and is announced as busy. A failure shows a
 * toast, and the switch keeps showing what the server still holds. A user who may only read their data
 * gets the reason in a tooltip, as the Archive switch does
 */
export function BalanceSign({ accountId, checked }: BalanceSignProps) {
  const id = useId()
  const { showToast } = useToast()
  const change = useSetBankReportsOwedAsPositive()
  const readOnlyReason = useReadOnlyReason()
  const reason = useDisabledReason(readOnlyReason)
  const reasonProps = getDisabledReasonProps<HTMLElement>(reason, {})

  const labelProps = {
    htmlFor: id,
    className: readOnlyReason || change.isPending ? 'cursor-not-allowed' : 'cursor-pointer',
    onClick: reasonProps.onClick,
    onMouseEnter: reasonProps.onMouseEnter,
    onMouseMove: reasonProps.onMouseMove,
    onMouseLeave: reasonProps.onMouseLeave,
  }

  return (
    <>
      {/* The switch's input is visually hidden, so a press lands on a label, and the labels refuse it as well
          while the switch is held for a reason or saving. The explanation's icon stays outside both, so
          pressing it or its panel never presses the switch and the switch's name is the visible label alone */}
      <div
        className="flex w-full items-center justify-between gap-2 border-t pt-3 text-sm sm:w-auto sm:justify-end sm:border-t-0 sm:pt-0 sm:text-xs"
        style={{ color: 'var(--app-text-muted)', borderColor: 'var(--app-border)' }}
      >
        <span className={`flex items-center gap-2 ${readOnlyReason ? 'opacity-60' : ''}`}>
          <label {...labelProps}>Owed shown as positive</label>
          <IconTooltip
            label="When to turn this on"
            placement="bottom"
            size={12}
            widthClassName="w-max max-w-52"
            avoidsLoneWord
            picksSideOnPress
            staysInSurface
          >
            <span className="font-normal normal-case">
              Please turn this on if the bank&apos;s balance shown here has what you owe with the wrong sign.
            </span>
          </IconTooltip>
        </span>
        <label {...labelProps}>
          <Switch
            id={id}
            checked={checked}
            disabled={change.isPending}
            busy={change.isPending}
            unavailable={readOnlyReason !== null}
            describedBy={reasonProps['aria-describedby']}
            onChange={(value) => {
              change.mutate(
                { accountId, value },
                {
                  onError: (cause) =>
                    showToast({ status: 'error', text: getSaveFailureMessage(cause, SAVE_FAILED_MESSAGE) }),
                },
              )
            }}
            onFocus={reasonProps.onFocus}
            onBlur={reasonProps.onBlur}
          />
        </label>
      </div>
      {reason.tooltip}
    </>
  )
}
