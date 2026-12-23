import type { KeyboardEvent } from 'react'
import type { AccountsOverview } from '@/api/accounts'
import CreateModalFieldLabelRow from '@/components/create-modal/FieldLabelRow'
import { useMoneyFormatters } from '@/hooks/useMoneyFormatters'
import { useMoneyInput } from '@/hooks/useMoneyInput'
import { formatCurrencySymbol, getSymbolInputStyle } from '@/utils/formatCurrency'
import { getCurrencyExponent } from '@/utils/moneyInput'

type BalanceFieldProps = {
  id: string
  errorId: string
  label: string
  account: Pick<AccountsOverview, 'currency'>
  text: string
  error?: string
  placeholder?: string
  disabled: boolean

  /** Says under the field what saving it records */
  hint: string
  onChange: (value: string, typed?: string) => void
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void
  onBlur: () => void
}

/** Money field for what an account holds or is worth, in the account's own currency */
export function BalanceField({
  id,
  errorId,
  label,
  account,
  text,
  error,
  placeholder,
  disabled,
  hint,
  onChange,
  onKeyDown,
  onBlur,
}: BalanceFieldProps) {
  const { currencies } = useMoneyFormatters()

  // Written the way the rest of the app writes it, in the reader's own language
  const symbol = currencies.some((currency) => currency.id === account.currency)
    ? formatCurrencySymbol(account.currency)
    : ''
  const input = useMoneyInput({
    value: text,
    exponent: getCurrencyExponent(currencies, account.currency),
    onChange,
    onBlur,
  })

  return (
    <>
      <CreateModalFieldLabelRow htmlFor={id} label={label} error={error} errorId={errorId}>
        <div className="relative">
          {symbol && (
            <span className="app-input-prefix pointer-events-none absolute left-4 top-1/2 -translate-y-1/2" aria-hidden>
              {symbol}
            </span>
          )}
          <input
            id={id}
            className={`app-input ${symbol ? 'pl-8' : ''} ${error ? 'app-input-error' : ''}`}
            style={getSymbolInputStyle(symbol)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            placeholder={placeholder}
            disabled={disabled}
            {...input}
            onKeyDown={onKeyDown}
          />
        </div>
      </CreateModalFieldLabelRow>
      <p className="mt-1.5 text-xs italic" style={{ color: 'var(--app-text-muted)' }}>
        {hint}
      </p>
    </>
  )
}
