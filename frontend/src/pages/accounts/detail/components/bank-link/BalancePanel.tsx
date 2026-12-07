import type { ReactNode } from 'react'
import { AnimatePresence } from 'motion/react'
import type { BankBalance } from '@/api/bank-sync'
import { Unfold } from '@/components/display/Unfold'
import { LabelWithHint } from '@/components/tooltips/LabelWithHint'
import { useAuth } from '@/hooks/useAuth'
import { useMoneyFormatters } from '@/hooks/useMoneyFormatters'
import { DATE_FORMATS, formatDate } from '@/utils/date'

type BalanceFactProps = {
  label: string
  value: string
  color: string

  /** Why the value reads as it does, shown after the label, and the name of the button that opens it */
  hint?: { label: string; text: ReactNode }
}

/**
 * One balance, labelled like the facts above it in the bank link section, with the label over a larger
 * figure. A value never breaks across lines, so a figure reads whole with its sign. On phones the
 * balances stack, and beside each other from the small breakpoint each takes an equal share of the
 * row, and never less than its own width
 */
function BalanceFact({ label, value, color, hint }: BalanceFactProps) {
  return (
    <div className="sm:min-w-max sm:flex-1">
      <dt
        className="flex shrink-0 items-center gap-1 text-xs font-medium uppercase"
        style={{ color: 'var(--app-text-subtle)' }}
      >
        <LabelWithHint label={label} hint={hint?.text} hintLabel={hint?.label} hintPlacement="top" />
      </dt>
      <dd
        className="mt-0.5 whitespace-nowrap font-financial text-xl font-semibold tabular-nums sm:text-lg"
        style={{ color }}
      >
        {value}
      </dd>
    </div>
  )
}

const GAP_HINT = {
  label: 'Why the balances differ',
  text: "Could come from items waiting for review or transactions the bank hasn't posted yet",
}

type BalancePanelProps = {
  balance: BankBalance
  currency: string
  providerName: string

  /** What the balances ask of the user, under a hairline at the panel's foot. It unfolds as it comes and goes */
  footer?: ReactNode

  /** A control about how the bank's balance is read, at the end of the caption's line or under it on a phone, such as the sign switch */
  captionControl?: ReactNode
}

/**
 * The bank's balance beside the ledger's at the end of the bank's balance date, and the ledger against
 * the bank, so a gap shows without anything correcting it. A bank balance that can't be read exactly
 * in the account's currency shows as unavailable, with nothing to compare. On phones each balance takes
 * a row, label on the left and amount on the right. On wider screens the balances share a row in
 * equal columns, and those too long to fit side by side move to another row. An explanation beside a
 * balance is about the comparison, so it opens above all the balances, or below them where there is
 * no room above, and covers none of them. A control about how the bank's balance is read shares the
 * caption's line on wider screens, and takes a row of its own under a hairline on phones. A footer, such as the balance
 * match offer, sits under the caption with no box of its own
 */
export function BalancePanel({ balance, currency, providerName, footer, captionControl }: BalancePanelProps) {
  const { formatCurrency, formatMovedCurrency } = useMoneyFormatters()
  const { user } = useAuth()
  const { amount, difference } = balance
  const asOf = formatDate(new Date(balance.balance_date), DATE_FORMATS.monthDayTime, user?.tz)

  return (
    <div
      className="rounded-xl p-4"
      style={{ background: 'var(--app-input-bg)', border: '1px solid var(--app-input-border)' }}
    >
      <dl className="flex flex-col gap-y-3 sm:flex-row sm:flex-wrap sm:gap-x-5 sm:gap-y-3" data-tooltip-subject>
        {amount === null ? (
          <BalanceFact
            label={providerName}
            value="Unavailable"
            color="var(--app-text-muted)"
            hint={{
              label: 'Why the balance is unavailable',
              text: `${providerName}'s balance can't be read exactly in ${currency}, so the app shows no comparison`,
            }}
          />
        ) : (
          <BalanceFact label={providerName} value={formatCurrency(amount, currency)} color="var(--app-text)" />
        )}
        <BalanceFact label="Ledger" value={formatCurrency(balance.ledger_balance, currency)} color="var(--app-text)" />
        {difference !== null &&
          (difference === 0 ? (
            <BalanceFact label="Difference" value="None" color="var(--app-positive)" />
          ) : (
            <BalanceFact
              label="Difference"
              value={formatMovedCurrency(difference, currency)}
              color="var(--app-warning-text)"
              hint={GAP_HINT}
            />
          ))}
      </dl>
      {/* The date alone. The bank's available balance says nothing the balances above don't */}
      <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-3 sm:gap-y-2">
        <p className="text-xs" style={{ color: 'var(--app-text-muted)' }}>
          As of {asOf}
        </p>
        {captionControl}
      </div>
      <AnimatePresence initial={false}>
        {footer && (
          <Unfold key="footer" clipsOnlyWhileChanging>
            <div className="border-t pt-4" style={{ borderColor: 'var(--app-border)' }}>
              {footer}
            </div>
          </Unfold>
        )}
      </AnimatePresence>
    </div>
  )
}
