import type {
  BudgetEditorModalErrorGetter,
  BudgetEditorModalFieldIds,
  BudgetEditorModalHandlers,
  BudgetEditorModalViewState,
} from '@/pages/budgets/components/budget-editor-modal/types'
import DateField from '@/components/date-field/DateField'
import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'
import BudgetEditorFieldLabelRow from '@/pages/budgets/components/shared/EditorFieldLabelRow'
import { budgetFieldErrorId } from '@/pages/budgets/utils/form'
import { RECURRENCE_OPTIONS } from '@/pages/budgets/constants'
import { cadenceSummary } from '@/pages/budgets/utils/budgetPeriods'
import { focusChosenOption, getFieldLabelId } from '@/utils/fieldLabel'

interface BudgetEditorModalCadenceSectionProps {
  state: BudgetEditorModalViewState
  ids: BudgetEditorModalFieldIds
  periodStartLabel: string
  cadenceSummaryText?: string
  recurrenceControlsLocked: boolean

  // Locks the recurrence type toggle while the budget is archived so no cadence edit can be staged
  fieldsLocked: boolean

  // Why Recurring can't be chosen, shown in a tooltip while the option stays focusable
  recurringUnavailableReason?: string
  showError: BudgetEditorModalErrorGetter
  handlers: BudgetEditorModalHandlers
}

/**
 * Renders recurrence type, frequency, period length, and start-date controls for budget editing
 */
export default function BudgetEditorModalCadenceSection({
  state,
  ids,
  periodStartLabel,
  cadenceSummaryText,
  recurrenceControlsLocked,
  fieldsLocked,
  recurringUnavailableReason,
  showError,
  handlers,
}: BudgetEditorModalCadenceSectionProps) {
  const { form } = state
  const { setField, onBlur, onRecursChange } = handlers
  // A start date the field refuses is left out of the summary, so it never describes a budget that
  // can't be saved
  const summaryForm = showError('periodStart') ? { ...form, periodStart: '' } : form

  return (
    <div className="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2 min-[1050px]:gap-x-3">
      <div className="flex min-h-0 flex-col items-center">
        <span
          className="flex h-4 shrink-0 items-center text-xs font-semibold leading-none"
          style={{ color: 'var(--app-accent)' }}
          aria-hidden
        >
          02
        </span>
        <span className="mt-1 w-px flex-1" style={{ backgroundColor: 'var(--app-border-strong)' }} aria-hidden />
      </div>

      <div className="min-w-0 space-y-2.5">
        <p className="flex h-4 items-center text-base font-bold leading-none" style={{ color: 'var(--app-accent)' }}>
          Cadence
        </p>

        <div className="grid gap-2.5 md:grid-cols-[10rem_minmax(0,1fr)] md:items-end">
          <div>
            <label
              id={getFieldLabelId(ids.recurrenceType)}
              className="app-label mb-1.5 block text-[0.9375rem] leading-5"
              onClick={() => focusChosenOption(ids.recurrenceType)}
            >
              Type
            </label>
            <div
              id={ids.recurrenceType}
              className={`app-segmented-control w-full ${fieldsLocked ? 'opacity-60' : ''}`}
              role="group"
              aria-labelledby={getFieldLabelId(ids.recurrenceType)}
            >
              <DisabledReasonButton
                type="button"
                className={`app-segmented-option flex-1 text-sm ${fieldsLocked ? 'cursor-not-allowed' : ''} ${form.recurs ? 'app-segmented-option-active' : ''}`}
                onClick={() => onRecursChange(true)}
                disabled={fieldsLocked}
                disabledReason={fieldsLocked ? undefined : recurringUnavailableReason}
                aria-pressed={form.recurs}
              >
                Recurring
              </DisabledReasonButton>
              <button
                type="button"
                className={`app-segmented-option flex-1 text-sm ${fieldsLocked ? 'cursor-not-allowed' : ''} ${!form.recurs ? 'app-segmented-option-active' : ''}`}
                onClick={() => onRecursChange(false)}
                disabled={fieldsLocked}
                aria-pressed={!form.recurs}
              >
                Once
              </button>
            </div>
          </div>

          <div>
            <label
              id={getFieldLabelId(ids.frequency)}
              className="app-label mb-1.5 block text-[0.9375rem] leading-5"
              onClick={() => focusChosenOption(ids.frequency)}
            >
              Frequency
            </label>
            {/*
              Edit locks recurrence cadence because changing it requires creating future periods differently
            */}
            <div
              id={ids.frequency}
              className={`app-segmented-control w-full ${recurrenceControlsLocked ? 'opacity-60' : ''}`}
              role="group"
              aria-labelledby={getFieldLabelId(ids.frequency)}
            >
              {RECURRENCE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={`app-segmented-option flex-1 text-sm ${recurrenceControlsLocked ? 'cursor-not-allowed' : ''} ${form.recurrenceFreq === option.value ? 'app-segmented-option-active' : ''}`}
                  onClick={() => setField('recurrenceFreq', option.value)}
                  disabled={recurrenceControlsLocked}
                  aria-pressed={form.recurrenceFreq === option.value}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Both label rows stay one line, since a date's error and one too long for its row go under the field, so
            the two fields start level */}
        <div className="grid gap-3 md:grid-cols-[10rem_minmax(0,1fr)]">
          <div className={`min-w-0 ${recurrenceControlsLocked || !form.recurs ? 'opacity-60' : ''}`}>
            <BudgetEditorFieldLabelRow htmlFor={ids.interval} label="Period length" error={showError('instanceLength')}>
              <input
                id={ids.interval}
                className={`app-input disabled:cursor-not-allowed ${showError('instanceLength') ? 'app-input-error' : ''}`}
                inputMode="numeric"
                value={form.instanceLength}
                onChange={(event) => setField('instanceLength', event.target.value.replace(/\D/g, ''))}
                onBlur={() => onBlur('instanceLength')}
                disabled={recurrenceControlsLocked || !form.recurs}
                readOnly={recurrenceControlsLocked}
                aria-invalid={showError('instanceLength') ? true : undefined}
                aria-describedby={showError('instanceLength') ? budgetFieldErrorId(ids.interval) : undefined}
              />
            </BudgetEditorFieldLabelRow>
          </div>

          <div className={`min-w-0 ${recurrenceControlsLocked ? 'opacity-60' : ''}`}>
            <BudgetEditorFieldLabelRow
              htmlFor={ids.periodStart}
              label={periodStartLabel}
              error={showError('periodStart')}
              errorUnderField
            >
              <DateField
                id={ids.periodStart}
                ariaLabel={periodStartLabel}
                value={form.periodStart}
                error={!!showError('periodStart')}
                describedById={budgetFieldErrorId(ids.periodStart)}
                disabled={recurrenceControlsLocked}
                onChange={(nextValue) => setField('periodStart', nextValue)}
                onBlur={() => onBlur('periodStart')}
              />
            </BudgetEditorFieldLabelRow>
          </div>
        </div>

        <p className="text-center text-sm leading-tight italic" style={{ color: 'var(--app-text-muted)' }}>
          {cadenceSummaryText ?? cadenceSummary(summaryForm)}
        </p>
      </div>
    </div>
  )
}
