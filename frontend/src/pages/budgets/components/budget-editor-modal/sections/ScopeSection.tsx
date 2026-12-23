import Dropdown from '@/components/dropdown/Dropdown'
import IconTooltip from '@/components/tooltips/IconTooltip'
import { CurrencyUnavailableTooltip } from '@/components/currency/CurrencyUnavailableTooltip'
import { useMoneyInput } from '@/hooks/useMoneyInput'
import type {
  BudgetEditorModalErrorGetter,
  BudgetEditorModalFieldIds,
  BudgetEditorModalHandlers,
  BudgetEditorModalOptions,
  BudgetEditorModalViewState,
} from '@/pages/budgets/components/budget-editor-modal/types'
import BudgetEditorFieldLabelRow from '@/pages/budgets/components/shared/EditorFieldLabelRow'
import { budgetFieldErrorId } from '@/pages/budgets/utils/form'
import { buildBudgetCurrencyOptions } from '@/pages/budgets/utils/money'
import { getSymbolInputStyle } from '@/utils/formatCurrency'
import { getCurrencyExponent, getMoneyPlaceholder } from '@/utils/moneyInput'
import { CURRENCY_LIST_LOADING, CURRENCY_LIST_NOTICE, type CurrencyListState } from '@/utils/currencyStatus'

interface BudgetEditorModalScopeSectionProps {
  state: BudgetEditorModalViewState
  options: BudgetEditorModalOptions
  ids: BudgetEditorModalFieldIds
  selectedCurrencySymbol: string
  namePlaceholder?: string

  // Stands in for the amount format when the field cannot take a limit at all, such as a budget
  // with no period yet
  limitPlaceholder?: string
  currencyReadOnly: boolean
  limitDisabled: boolean
  isLimitLocked: boolean

  // Explains why the authoritative own-currency lock applies
  currencyState: CurrencyListState

  // Locks every editable field while the budget is archived so only the archive toggle stays live
  fieldsLocked: boolean
  showError: BudgetEditorModalErrorGetter
  handlers: BudgetEditorModalHandlers
}

/**
 * Renders budget name, currency, and limit controls for create and edit forms
 */
export default function BudgetEditorModalScopeSection({
  state,
  options,
  ids,
  selectedCurrencySymbol,
  namePlaceholder,
  limitPlaceholder,
  currencyReadOnly,
  limitDisabled,
  isLimitLocked,
  currencyState,
  fieldsLocked,
  showError,
  handlers,
}: BudgetEditorModalScopeSectionProps) {
  const { form } = state
  const { currencies } = options
  const { setField, onBlur } = handlers
  const limitExponent = getCurrencyExponent(currencies, form.currency)
  const limitInput = useMoneyInput({
    value: form.limit,
    exponent: limitExponent,
    onChange: (value) => setField('limit', value),
    onBlur: () => onBlur('limit'),
  })

  return (
    <div className="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2 min-[1050px]:gap-x-3">
      <div className="flex min-h-0 flex-col items-center">
        <span
          className="flex h-4 shrink-0 items-center text-xs font-semibold leading-none"
          style={{ color: 'var(--app-accent)' }}
          aria-hidden
        >
          01
        </span>
        <span className="mt-1 w-px flex-1" style={{ backgroundColor: 'var(--app-border-strong)' }} aria-hidden />
      </div>

      <div className="min-w-0 space-y-3">
        <p className="flex h-4 items-center text-base font-bold leading-none" style={{ color: 'var(--app-accent)' }}>
          Scope
        </p>

        <div>
          <BudgetEditorFieldLabelRow htmlFor={ids.name} label="Name" error={showError('name')}>
            <input
              id={ids.name}
              className={`app-input disabled:cursor-not-allowed disabled:opacity-60 ${showError('name') ? 'app-input-error' : ''}`}
              placeholder={namePlaceholder}
              value={form.name}
              onChange={(event) => setField('name', event.target.value)}
              onBlur={() => onBlur('name')}
              disabled={fieldsLocked}
              aria-invalid={showError('name') ? true : undefined}
              aria-describedby={showError('name') ? budgetFieldErrorId(ids.name) : undefined}
            />
          </BudgetEditorFieldLabelRow>
        </div>

        {/* Currency and Limit stack at every width, since the currency label names the currency and is too long for half a row */}
        <div>
          <BudgetEditorFieldLabelRow
            htmlFor={ids.currency}
            label={
              <span className="inline-flex items-center gap-2">
                Currency
                <IconTooltip label="Budget display currency" modalFieldTabStop>
                  This is the budget’s display currency.
                </IconTooltip>
                {currencyState === 'loading' && (
                  <IconTooltip label="Loading currencies" modalFieldTabStop>
                    {CURRENCY_LIST_LOADING}
                  </IconTooltip>
                )}
                {currencyState === 'unavailable' && (
                  <IconTooltip label="Currency list unavailable" level="important" modalFieldTabStop>
                    {CURRENCY_LIST_NOTICE}
                  </IconTooltip>
                )}
              </span>
            }
            error={showError('currency')}
          >
            {currencyReadOnly ? (
              <input
                id={ids.currency}
                className="app-input disabled:cursor-not-allowed disabled:opacity-60"
                value={form.currency}
                placeholder={currencyState === 'loading' ? CURRENCY_LIST_LOADING : undefined}
                disabled
                readOnly
              />
            ) : (
              <Dropdown
                id={ids.currency}
                options={buildBudgetCurrencyOptions(currencies)}
                value={form.currency}
                onChange={(value) => setField('currency', value)}
                hasError={!!showError('currency')}
                describedBy={showError('currency') ? budgetFieldErrorId(ids.currency) : undefined}
                placeholder={currencies.length === 0 ? 'Loading currencies...' : 'Select currency...'}
                searchable
                searchPlaceholder="Search currencies..."
              />
            )}
          </BudgetEditorFieldLabelRow>
        </div>

        <div>
          <BudgetEditorFieldLabelRow
            htmlFor={ids.limit}
            label={
              <span className="inline-flex items-center gap-2">
                Limit
                <CurrencyUnavailableTooltip
                  unavailable={isLimitLocked}
                  currencyState={currencyState}
                  label="Limit unavailable"
                />
              </span>
            }
            error={showError('limit')}
          >
            <div className="relative">
              {selectedCurrencySymbol && (
                <span
                  className="app-input-prefix pointer-events-none absolute left-4 top-1/2 -translate-y-1/2"
                  aria-hidden
                >
                  {selectedCurrencySymbol}
                </span>
              )}
              <input
                id={ids.limit}
                className={`app-input disabled:cursor-not-allowed disabled:opacity-60 ${selectedCurrencySymbol ? 'pl-8' : ''} ${showError('limit') ? 'app-input-error' : ''}`}
                style={getSymbolInputStyle(selectedCurrencySymbol)}
                placeholder={isLimitLocked ? undefined : (limitPlaceholder ?? getMoneyPlaceholder(limitExponent))}
                disabled={limitDisabled || fieldsLocked || isLimitLocked}
                aria-invalid={showError('limit') ? true : undefined}
                aria-describedby={showError('limit') ? budgetFieldErrorId(ids.limit) : undefined}
                {...limitInput}
              />
            </div>
          </BudgetEditorFieldLabelRow>
        </div>
      </div>
    </div>
  )
}
