import { useId, useState, type ChangeEvent, type ClipboardEvent, type KeyboardEvent } from 'react'
import { DEFAULT_RUNWAY_THRESHOLDS, RUNWAY_BAND_STYLE, clamp } from '@/utils/runway'

type RunwayBandLegendProps = {
  band: keyof typeof RUNWAY_BAND_STYLE

  /** The field's label, beside the band's colour dot */
  label: string
  value: string
} & (
  | {
      inputValue: number
      inputMin: number
      inputMax: number
      onInputChange: (value: number) => void
    }
  | {
      inputValue?: never
      inputMin?: never
      inputMax?: never
      onInputChange?: never
    }
)

/**
 * Renders one runway band as a settings field in the quiet style: the band's colour dot and name over
 * either its editable threshold in months or, for the band between the two thresholds, its range as text
 */
export function RunwayBandLegend(props: RunwayBandLegendProps) {
  const { band, label, value } = props
  const style = RUNWAY_BAND_STYLE[band]
  const inputId = useId()
  const hasInput = props.onInputChange !== undefined
  const inputValue = hasInput ? props.inputValue : undefined
  const formattedInputValue = formatThresholdInputValue(inputValue)
  const [inputDraft, setInputDraft] = useState<string | null>(null)
  const inputText = inputDraft ?? formattedInputValue

  /**
   * Allows partial decimal input while still updating valid threshold values immediately
   */
  const handleInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (!props.onInputChange) return
    const nextText = event.currentTarget.value
    setInputDraft(nextText)
    if (nextText.trim() === '' || nextText === '.') return

    const nextValue = Number(nextText)
    if (Number.isFinite(nextValue)) props.onInputChange(nextValue)
  }

  /**
   * Restores invalid or out-of-range text to a valid threshold when editing ends
   */
  const handleInputBlur = () => {
    if (!props.onInputChange) return

    const trimmedText = inputText.trim()
    const nextValue = Number(trimmedText)
    const invalidValue =
      trimmedText === '' ||
      trimmedText === '.' ||
      !Number.isFinite(nextValue) ||
      nextValue < props.inputMin ||
      nextValue > props.inputMax
    const fallbackValue = clamp(defaultThresholdInputValue(band), props.inputMin, props.inputMax)
    const committedValue = invalidValue ? fallbackValue : nextValue

    props.onInputChange(committedValue)
    setInputDraft(null)
  }

  return (
    <div className="settings-field block min-w-0 space-y-1.5">
      <div className="flex items-center gap-2">
        <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: style.fg }} />
        {props.onInputChange ? (
          <label htmlFor={inputId} className="settings-field-label">
            {label}
          </label>
        ) : (
          <span className="settings-field-label">{label}</span>
        )}
      </div>
      {props.onInputChange ? (
        <div className="relative">
          <input
            id={inputId}
            className="app-input app-runway-threshold-input pr-20 font-financial"
            type="text"
            inputMode="decimal"
            value={inputText}
            onChange={handleInputChange}
            onFocus={() => setInputDraft(formattedInputValue)}
            onBlur={handleInputBlur}
            onKeyDown={handleThresholdInputKeyDown}
            onPaste={handleThresholdInputPaste}
          />
          <span
            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm"
            style={{ color: 'var(--app-text-muted)' }}
          >
            {Number(inputText) === 1 ? 'month' : 'months'}
          </span>
        </div>
      ) : (
        <p className="settings-field-static font-financial">{value}</p>
      )}
    </div>
  )
}

/**
 * Blocks characters that would make threshold text impossible to parse as a decimal month count
 */
function handleThresholdInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
  if (event.metaKey || event.ctrlKey) return
  if (event.key.length !== 1) return

  const input = event.currentTarget
  const selectionStart = input.selectionStart ?? input.value.length
  const selectionEnd = input.selectionEnd ?? input.value.length
  const nextValue = `${input.value.slice(0, selectionStart)}${event.key}${input.value.slice(selectionEnd)}`

  if (!isThresholdInputText(nextValue)) event.preventDefault()
}

/**
 * Blocks pasted text that would bypass the same decimal-only threshold constraint
 */
function handleThresholdInputPaste(event: ClipboardEvent<HTMLInputElement>) {
  const input = event.currentTarget
  const pastedText = event.clipboardData.getData('text').trim()
  const selectionStart = input.selectionStart ?? input.value.length
  const selectionEnd = input.selectionEnd ?? input.value.length
  const nextValue = `${input.value.slice(0, selectionStart)}${pastedText}${input.value.slice(selectionEnd)}`

  if (!isThresholdInputText(nextValue)) event.preventDefault()
}

function isThresholdInputText(value: string) {
  return /^\d*\.?\d*$/.test(value)
}

function defaultThresholdInputValue(band: keyof typeof RUNWAY_BAND_STYLE) {
  return band === 'healthy' ? DEFAULT_RUNWAY_THRESHOLDS.healthyAtMonths : DEFAULT_RUNWAY_THRESHOLDS.riskyBelowMonths
}

function formatThresholdInputValue(value: number | undefined) {
  if (value === undefined) return ''

  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}
