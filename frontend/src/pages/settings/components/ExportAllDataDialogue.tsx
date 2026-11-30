import { useId, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { Download } from 'lucide-react'
import type { DataExportRange } from '@/api/user'
import { useBankDateRange } from '@/components/bank-link-flow/dateRange'
import { RANGE_CROSSED_MESSAGE } from '@/components/bank-link-flow/constants'
import { BankDateRangeFields } from '@/components/bank-link-flow/DateRangeFields'
import { Unfold } from '@/components/display/Unfold'
import { Checkbox } from '@/components/forms/Checkbox'
import { ModalFormFooter } from '@/components/modal/FormFooter'
import type { ModalLevel } from '@/components/modal/Shell'
import { ModalTitledPanel } from '@/components/modal/TitledPanel'
import { useRefusedSubmit } from '@/hooks/useRefusedSubmit'

const RANGE_CHOICE_LABEL = 'Choose a date range'

// The words the import's date range uses for a date begun and not finished
const INCOMPLETE_DATE_MESSAGE = 'Enter the whole date, or clear it'

// The fields a press of Export can find a problem with, in the order the dialogue draws them
const EXPORT_RANGE_FIELDS = ['rangeFrom', 'rangeTo'] as const

const EXPORT_RANGE_FIELD_IDS = {
  rangeFrom: 'export-range-from',
  rangeTo: 'export-range-to',
} as const

type ExportAllDataDialogueProps = {
  open: boolean

  /** `stacked` where the dialogue opens over another dialogue, such as the one asking before a profile is deleted */
  level: ModalLevel
  exporting: boolean

  /** Why the last export was refused or failed, said beside the buttons */
  error: string | null
  onExport: (range: DataExportRange) => void

  /** Told when the range is edited, so a reason given for the range before it stops showing */
  onRangeChange: () => void
  onClose: () => void
}

/**
 * Asks which days of the user's data to export. All time is the default, and choosing a date range keeps
 * only the rows that sit on a day, such as transactions, budget periods and bank items. Everything else
 * is always exported, so each file of a long history split into ranges stands on its own. The server says
 * when a range is too large to serve, and its reason shows beside the buttons so the range can be shortened
 */
export function ExportAllDataDialogue({
  open,
  level,
  exporting,
  error,
  onExport,
  onRangeChange,
  onClose,
}: ExportAllDataDialogueProps) {
  const titleId = useId()
  const descriptionId = useId()
  const [choosesRange, setChoosesRange] = useState(false)
  const dateRange = useBankDateRange(undefined)
  // A date begun but not finished reads as empty, so the date field's flag tells it from a cleared field
  const [partlyTyped, setPartlyTyped] = useState({ from: false, to: false })
  const refusal = useRefusedSubmit(
    {
      // Either end may stay empty to run without that limit, but one begun and left unfinished is a mistake
      rangeFrom: !choosesRange
        ? undefined
        : partlyTyped.from
          ? INCOMPLETE_DATE_MESSAGE
          : dateRange.from && dateRange.crossed
            ? RANGE_CROSSED_MESSAGE
            : undefined,
      rangeTo: choosesRange && partlyTyped.to ? INCOMPLETE_DATE_MESSAGE : undefined,
    },
    EXPORT_RANGE_FIELDS,
    EXPORT_RANGE_FIELD_IDS,
  )

  function confirm() {
    if (!refusal.guard()) return
    onExport(choosesRange ? { from: dateRange.from, to: dateRange.to } : {})
  }

  function toggleRange() {
    if (exporting) return
    setChoosesRange((chosen) => !chosen)
    // The fields mount empty each time the range is chosen, so a date begun before they went is gone with them
    setPartlyTyped({ from: false, to: false })
    onRangeChange()
  }

  return (
    <ModalTitledPanel
      open={open}
      onClose={onClose}
      titleId={titleId}
      descriptionId={descriptionId}
      eyebrow="Export"
      title="Export all data"
      RailIcon={Download}
      railLabel="Export"
      level={level}
      closeDisabled={exporting}
      footer={
        <ModalFormFooter
          submitLabel="Export"
          submitDisabled={exporting}
          submitBlockedReason={refusal.blockedReason}
          submitWidthClassName="w-full sm:w-auto"
          holdsButtonWidth
          error={error}
          level={level}
          onCancel={onClose}
          onPrimary={confirm}
        />
      }
    >
      <div className="space-y-4 pb-2">
        <p id={descriptionId} className="text-sm leading-6" style={{ color: 'var(--app-text)' }}>
          Everything you own downloads as one ZIP of CSV files. A date range keeps only the transactions, budget periods
          and bank items in it, and a date left empty has no limit.
        </p>
        <div className="flex items-start gap-3">
          <Checkbox checked={choosesRange} disabled={exporting} label={RANGE_CHOICE_LABEL} onChange={toggleRange} />
          {/* The checkbox is the keyboard and assistive target, so its text only has to take a click */}
          <div className="min-w-0 cursor-pointer" onClick={toggleRange}>
            <p className="text-sm font-medium leading-5" style={{ color: 'var(--app-text)' }}>
              {RANGE_CHOICE_LABEL}
            </p>
            <p className="text-xs" style={{ color: 'var(--app-text-muted)' }}>
              Off exports all time
            </p>
          </div>
        </div>
        <AnimatePresence initial={false}>
          {choosesRange && (
            <Unfold key="range-fields" clipsOnlyWhileChanging>
              <BankDateRangeFields
                dateRange={dateRange}
                ids={{ from: EXPORT_RANGE_FIELD_IDS.rangeFrom, to: EXPORT_RANGE_FIELD_IDS.rangeTo }}
                errors={{ from: refusal.errors.rangeFrom, to: refusal.errors.rangeTo }}
                onBlur={(end) => refusal.touch(end === 'from' ? 'rangeFrom' : 'rangeTo')}
                onPartlyTyped={(end, isPartlyTyped) => {
                  setPartlyTyped((current) => ({ ...current, [end]: isPartlyTyped }))
                  onRangeChange()
                }}
                disabled={exporting}
              />
            </Unfold>
          )}
        </AnimatePresence>
      </div>
    </ModalTitledPanel>
  )
}
