import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import {
  RUNWAY_BAND_STYLE,
  RUNWAY_THRESHOLD_MAX_MONTHS,
  RUNWAY_THRESHOLD_MIN_MONTHS,
  RUNWAY_THRESHOLD_MIN_SEPARATION_MONTHS,
  RUNWAY_THRESHOLD_STEP_MONTHS,
  clamp,
  normalizeRunwayThresholds,
  roundRunwayThreshold,
} from '@/utils/runway'
import type { RunwayThresholds } from '@/api/user'
import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import { RunwayBandLegend } from './BandLegend'
import {
  formatThresholdMonths,
  getRunwayThresholdGradient,
  thresholdFromRailPoint,
  thresholdPct,
} from './thresholdSliderUtils'

interface RunwayThresholdSliderProps {
  thresholds: RunwayThresholds
  onThresholdChange: (field: keyof RunwayThresholds, value: number) => void
}

interface ThresholdHandleProps {
  band: keyof typeof RUNWAY_BAND_STYLE
  value: string
  pct: number
  ariaLabel: string
  currentValue: number
  minValue: number
  maxValue: number
  isDragging: boolean

  /** Why the handle can't be moved, or null while it can. It then shows the reason and starts no drag */
  disabledReason: string | null
  onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void
  onPointerMove: (event: PointerEvent<HTMLButtonElement>) => void
  onPointerUp: (event: PointerEvent<HTMLButtonElement>) => void
  onPointerCancel: (event: PointerEvent<HTMLButtonElement>) => void
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void
}

/**
 * Renders the runway threshold slider with pointer, keyboard, and text-input editing
 */
export function RunwayThresholdSlider({ thresholds, onThresholdChange }: RunwayThresholdSliderProps) {
  const railRef = useRef<HTMLDivElement>(null)

  // The thresholds are a setting that changes how the user's data reads, so they are held while it is read-only
  const readOnlyReason = useReadOnlyReason()
  const [draggingField, setDraggingField] = useState<keyof RunwayThresholds | null>(null)
  const [dragPreview, setDragPreview] = useState<{ field: keyof RunwayThresholds; value: number } | null>(null)
  const safeThresholds = normalizeRunwayThresholds(thresholds)
  const riskyMax = safeThresholds.healthyAtMonths - RUNWAY_THRESHOLD_MIN_SEPARATION_MONTHS
  const healthyMin = safeThresholds.riskyBelowMonths + RUNWAY_THRESHOLD_MIN_SEPARATION_MONTHS
  const displayRiskyMonths =
    dragPreview?.field === 'riskyBelowMonths' ? dragPreview.value : safeThresholds.riskyBelowMonths
  const displayHealthyMonths =
    dragPreview?.field === 'healthyAtMonths' ? dragPreview.value : safeThresholds.healthyAtMonths
  const riskyPct = thresholdPct(displayRiskyMonths)
  const healthyPct = thresholdPct(displayHealthyMonths)
  const trackGradient = getRunwayThresholdGradient(riskyPct, healthyPct)

  /**
   * Keeps the risky threshold below the healthy threshold by the configured separation
   */
  const updateRiskyThreshold = (value: number) => {
    onThresholdChange('riskyBelowMonths', clamp(value, RUNWAY_THRESHOLD_MIN_MONTHS, riskyMax))
  }

  /**
   * Keeps the healthy threshold above the risky threshold by the configured separation
   */
  const updateHealthyThreshold = (value: number) => {
    onThresholdChange('healthyAtMonths', clamp(value, healthyMin, RUNWAY_THRESHOLD_MAX_MONTHS))
  }
  const updateThreshold = (field: keyof RunwayThresholds, value: number) => {
    if (field === 'riskyBelowMonths') updateRiskyThreshold(value)
    else updateHealthyThreshold(value)
  }

  /**
   * Applies the active opposing threshold as a dynamic boundary for drag updates
   */
  const clampThresholdForField = (field: keyof RunwayThresholds, value: number) => {
    if (field === 'riskyBelowMonths') return clamp(value, RUNWAY_THRESHOLD_MIN_MONTHS, riskyMax)

    return clamp(value, healthyMin, RUNWAY_THRESHOLD_MAX_MONTHS)
  }

  /**
   * Converts pointer movement into a rounded threshold value while keeping drag preview smooth
   */
  const updateThresholdFromPointer = (field: keyof RunwayThresholds, clientX: number) => {
    const nextValue = thresholdFromRailPoint(clientX, railRef.current)
    if (nextValue === null) return

    const clampedValue = clampThresholdForField(field, nextValue)
    setDragPreview({ field, value: clampedValue })
    updateThreshold(field, roundRunwayThreshold(clampedValue))
  }

  /**
   * Captures pointer movement so dragging remains stable when the cursor leaves the handle
   */
  const startDragging = (field: keyof RunwayThresholds, event: PointerEvent<HTMLButtonElement>) => {
    if (readOnlyReason !== null) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    setDraggingField(field)
    updateThresholdFromPointer(field, event.clientX)
  }

  /**
   * Ignores pointer movement from the inactive handle during a drag interaction
   */
  const moveDragging = (field: keyof RunwayThresholds, event: PointerEvent<HTMLButtonElement>) => {
    if (draggingField !== field) return
    updateThresholdFromPointer(field, event.clientX)
  }

  /**
   * Commits the final drag position before clearing pointer capture and preview state
   */
  const stopDragging = (event: PointerEvent<HTMLButtonElement>) => {
    if (draggingField !== null) updateThresholdFromPointer(draggingField, event.clientX)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    setDraggingField(null)
    setDragPreview(null)
  }

  /**
   * Supports keyboard slider controls using the same threshold boundaries as pointer input
   */
  const handleThresholdKeyDown = (field: keyof RunwayThresholds, event: KeyboardEvent<HTMLButtonElement>) => {
    const currentValue = field === 'riskyBelowMonths' ? safeThresholds.riskyBelowMonths : safeThresholds.healthyAtMonths
    const lowerBound = field === 'riskyBelowMonths' ? RUNWAY_THRESHOLD_MIN_MONTHS : healthyMin
    const upperBound = field === 'riskyBelowMonths' ? riskyMax : RUNWAY_THRESHOLD_MAX_MONTHS
    const keyValue: Record<string, number> = {
      ArrowLeft: currentValue - RUNWAY_THRESHOLD_STEP_MONTHS,
      ArrowDown: currentValue - RUNWAY_THRESHOLD_STEP_MONTHS,
      ArrowRight: currentValue + RUNWAY_THRESHOLD_STEP_MONTHS,
      ArrowUp: currentValue + RUNWAY_THRESHOLD_STEP_MONTHS,
      Home: lowerBound,
      End: upperBound,
    }
    const nextValue = keyValue[event.key]
    if (nextValue === undefined) return

    event.preventDefault()
    updateThreshold(field, nextValue)
  }

  return (
    <div className="space-y-5">
      <div>
        <div className="relative h-8 w-full">
          <ThresholdHandle
            band="risky"
            value={`< ${formatThresholdMonths(safeThresholds.riskyBelowMonths)}`}
            pct={riskyPct}
            ariaLabel="Risky threshold"
            currentValue={safeThresholds.riskyBelowMonths}
            minValue={RUNWAY_THRESHOLD_MIN_MONTHS}
            maxValue={riskyMax}
            isDragging={draggingField === 'riskyBelowMonths'}
            disabledReason={readOnlyReason}
            onPointerDown={(event) => startDragging('riskyBelowMonths', event)}
            onPointerMove={(event) => moveDragging('riskyBelowMonths', event)}
            onPointerUp={stopDragging}
            onPointerCancel={stopDragging}
            onKeyDown={(event) => handleThresholdKeyDown('riskyBelowMonths', event)}
          />
          <ThresholdHandle
            band="healthy"
            value={`>= ${formatThresholdMonths(safeThresholds.healthyAtMonths)}`}
            pct={healthyPct}
            ariaLabel="Healthy threshold"
            currentValue={safeThresholds.healthyAtMonths}
            minValue={healthyMin}
            maxValue={RUNWAY_THRESHOLD_MAX_MONTHS}
            isDragging={draggingField === 'healthyAtMonths'}
            disabledReason={readOnlyReason}
            onPointerDown={(event) => startDragging('healthyAtMonths', event)}
            onPointerMove={(event) => moveDragging('healthyAtMonths', event)}
            onPointerUp={stopDragging}
            onPointerCancel={stopDragging}
            onKeyDown={(event) => handleThresholdKeyDown('healthyAtMonths', event)}
          />

          {/* A slim rail in the three band colours. The fields below name each band beside its colour, so the
              rail carries no text of its own */}
          <div
            ref={railRef}
            className="absolute inset-x-0 top-3 h-2 rounded-full"
            style={{ background: trackGradient }}
          />
        </div>
        <div className="flex justify-between font-financial text-xs" style={{ color: 'var(--app-text-subtle)' }}>
          <span>{RUNWAY_THRESHOLD_MIN_MONTHS} months</span>
          <span>{RUNWAY_THRESHOLD_MAX_MONTHS} months</span>
        </div>
      </div>

      {/* The two threshold fields are held with the handles. The handles name the reason, so the fields only need
          to be unavailable */}
      <fieldset
        disabled={readOnlyReason !== null}
        className="settings-field-grid settings-field-grid-max-3 m-0 min-w-0 border-0 p-0"
      >
        <RunwayBandLegend
          band="risky"
          label="Risky below"
          value={`< ${formatThresholdMonths(safeThresholds.riskyBelowMonths)}`}
          inputValue={safeThresholds.riskyBelowMonths}
          inputMin={RUNWAY_THRESHOLD_MIN_MONTHS}
          inputMax={riskyMax}
          onInputChange={updateRiskyThreshold}
        />
        <RunwayBandLegend
          band="low"
          label="Low"
          value={`${formatMonthCount(safeThresholds.riskyBelowMonths)} to ${formatMonthCount(safeThresholds.healthyAtMonths)} months`}
        />
        <RunwayBandLegend
          band="healthy"
          label="Healthy at"
          value={`>= ${formatThresholdMonths(safeThresholds.healthyAtMonths)}`}
          inputValue={safeThresholds.healthyAtMonths}
          inputMin={healthyMin}
          inputMax={RUNWAY_THRESHOLD_MAX_MONTHS}
          onInputChange={updateHealthyThreshold}
        />
      </fieldset>
    </div>
  )
}

/**
 * Renders a draggable threshold handle with slider accessibility metadata
 */
function ThresholdHandle({
  band,
  value,
  pct,
  ariaLabel,
  currentValue,
  minValue,
  maxValue,
  isDragging,
  disabledReason,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onKeyDown,
}: ThresholdHandleProps) {
  const style = RUNWAY_BAND_STYLE[band]

  return (
    <div
      className={`absolute inset-y-0 z-20 -translate-x-1/2 ${isDragging ? '' : 'transition-[left]'}`}
      style={{ left: `${pct}%` }}
    >
      <DisabledReasonButton
        role="slider"
        aria-label={ariaLabel}
        disabledReason={disabledReason}
        aria-valuemin={minValue}
        aria-valuemax={maxValue}
        aria-valuenow={currentValue}
        aria-valuetext={value}
        className={`absolute left-1/2 top-4 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 [transition:transform_var(--app-ease-duration)_var(--app-ease-curve),var(--app-focus-fade)] ${isDragging ? 'scale-110 cursor-grabbing' : disabledReason ? 'cursor-not-allowed' : 'cursor-grab'}`}
        style={{
          background: 'var(--app-bg)',
          borderColor: style.fg,
          boxShadow: '0 0 0 3px var(--app-bg), var(--app-shadow-soft)',
          color: style.fg,
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onKeyDown={onKeyDown}
      />
    </div>
  )
}

/**
 * Writes a month count as a bare number, with one decimal for a half month
 */
function formatMonthCount(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}
