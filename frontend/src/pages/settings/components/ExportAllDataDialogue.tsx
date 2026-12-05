import { useId, useState } from 'react'
import { Download } from 'lucide-react'
import { useDataExportDays, type DataExportRange } from '@/api/user'
import { useBankDateRange } from '@/components/bank-link-flow/dateRange'
import { RANGE_CROSSED_MESSAGE } from '@/components/bank-link-flow/constants'
import { BankDateRangeFields } from '@/components/bank-link-flow/DateRangeFields'
import { ExportProgressBody, ExportProgressFooter } from '@/components/export/ExportProgressModal'
import { CheckboxOption } from '@/components/forms/CheckboxOption'
import { ModalFormFooter } from '@/components/modal/FormFooter'
import type { ModalLevel } from '@/components/modal/Shell'
import { ModalTitledPanel } from '@/components/modal/TitledPanel'
import { useProgressHeldWhileClosing } from '@/hooks/useProgressHeldWhileClosing'
import { useRefusedSubmit } from '@/hooks/useRefusedSubmit'
import type { ExportProgressState } from '@/utils/exportProgress'

const EXPORT_ALL_LABEL = 'Export all'

// Why the dates are locked while Export all is ticked, and how to choose them instead
const LOCKED_RANGE_REASON = '"Export all" covers all your data. Please untick "Export all" to choose your own dates.'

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
  /** Where the export stands once started, or null before then. While it is set, the dialogue shows the export's progress */
  progress: ExportProgressState | null

  /** Why the last export was refused or failed, said beside the buttons */
  error: string | null
  onExport: (range: DataExportRange) => void

  /** Told when the range is edited, so a reason given for the range before it stops showing */
  onRangeChange: () => void
  onClose: () => void

  /** Stops the export the dialogue started */
  onCancelExport: () => void
}

/**
 * Asks which days of the user's data to export. Export all is ticked on opening, and the dates then sit
 * greyed and locked at the first and last day of the user's dated rows, the days an export of all time
 * covers. With no dated row yet, they run from the day the profile was created to today. Unticking it
 * unlocks them, starting from those days, so a range keeps only the rows that sit on
 * a day, such as transactions, budget periods and bank items. Everything else is always exported, so each
 * file of a long history split into ranges stands on its own. The server says when a range is too large
 * to serve, and its reason shows beside the buttons so the range can be shortened. Once Export is pressed,
 * the dialogue shows the export's progress in place of its fields until the file saves
 */
export function ExportAllDataDialogue({
  open,
  level,
  progress: liveProgress,
  error,
  onExport,
  onRangeChange,
  onClose,
  onCancelExport,
}: ExportAllDataDialogueProps) {
  const titleId = useId()
  const descriptionId = useId()
  const { shown: progress, clear } = useProgressHeldWhileClosing(liveProgress, open)
  const [exportsAll, setExportsAll] = useState(true)
  // Whether Export all has been toggled since the dialogue opened, so the dates ease into each new look but open
  // already locked
  const [toggled, setToggled] = useState(false)
  const dateRange = useBankDateRange(undefined)
  const days = useDataExportDays(open)
  // A date begun but not finished reads as empty, so the date field's flag tells it from a cleared field
  const [partlyTyped, setPartlyTyped] = useState({ from: false, to: false })
  const refusal = useRefusedSubmit(
    {
      // Either end may stay empty to run without that limit, but one begun and left unfinished is a mistake
      rangeFrom: exportsAll
        ? undefined
        : partlyTyped.from
          ? INCOMPLETE_DATE_MESSAGE
          : dateRange.from && dateRange.crossed
            ? RANGE_CROSSED_MESSAGE
            : undefined,
      rangeTo: !exportsAll && partlyTyped.to ? INCOMPLETE_DATE_MESSAGE : undefined,
    },
    EXPORT_RANGE_FIELDS,
    EXPORT_RANGE_FIELD_IDS,
  )

  // Locked, the fields show the days all time covers, and what was typed before waits underneath
  const shownRange = exportsAll
    ? { ...dateRange, from: days?.first ?? '', to: days?.last ?? '', crossed: false }
    : dateRange

  function confirm() {
    if (!refusal.guard()) return
    onExport(exportsAll ? {} : { from: dateRange.from, to: dateRange.to })
  }

  function toggleExportAll() {
    // Unlocked for the first time, the fields start from the days all time covers
    if (exportsAll && !dateRange.from && !dateRange.to && days) {
      dateRange.setFrom(days.first)
      dateRange.setTo(days.last)
    }
    setExportsAll((all) => !all)
    setToggled(true)
    // A date begun and not finished is lost when the fields change hands, though a whole date is kept
    setPartlyTyped({ from: false, to: false })
    // Ticking makes the range all time, so a reason given for another range goes, and so does one given for all
    // time when unticking brings back dates typed earlier. Unticking into the days all time covers changes no
    // date, and a reason telling the user which date to change has to stay in view to be followed
    const keepsRange = exportsAll && !dateRange.from && !dateRange.to
    if (!keepsRange) onRangeChange()
  }

  return (
    <ModalTitledPanel
      open={open}
      onClose={liveProgress ? onCancelExport : onClose}
      onExitComplete={clear}
      titleId={titleId}
      descriptionId={descriptionId}
      eyebrow="Export"
      title={progress ? 'Exporting your data' : 'Export all data'}
      RailIcon={Download}
      railLabel="Export"
      level={level}
      footer={
        progress ? (
          <ExportProgressFooter onCancel={onCancelExport} level={level} takeFocus />
        ) : (
          <ModalFormFooter
            submitLabel="Export"
            submitDisabled={false}
            submitBlockedReason={refusal.blockedReason}
            submitWidthClassName="w-full sm:w-auto"
            holdsButtonWidth
            error={error}
            level={level}
            onCancel={onClose}
            onPrimary={confirm}
          />
        )
      }
    >
      {progress ? (
        <ExportProgressBody progress={progress} descriptionId={descriptionId} />
      ) : (
        <div className="space-y-4 pb-2">
          <p id={descriptionId} className="text-sm leading-6" style={{ color: 'var(--app-text)' }}>
            Everything you own downloads as one ZIP of CSV files. If you untick "Export all", transactions, budget periods
            and bank items with a date are kept only between the two dates, and a date left empty has no limit.
          </p>
          {/* Remounted on each change of hands, so a date begun in the fields is not carried across */}
          <BankDateRangeFields
            key={exportsAll ? 'locked' : 'open'}
            dateRange={shownRange}
            ids={{ from: EXPORT_RANGE_FIELD_IDS.rangeFrom, to: EXPORT_RANGE_FIELD_IDS.rangeTo }}
            errors={{ from: refusal.errors.rangeFrom, to: refusal.errors.rangeTo }}
            onBlur={(end) => refusal.touch(end === 'from' ? 'rangeFrom' : 'rangeTo')}
            onPartlyTyped={(end, isPartlyTyped) => {
              setPartlyTyped((current) => ({ ...current, [end]: isPartlyTyped }))
              onRangeChange()
            }}
            disabled={exportsAll}
            disabledReason={LOCKED_RANGE_REASON}
            lockSwap={toggled ? (exportsAll ? 'to-locked' : 'to-open') : null}
          />
          <CheckboxOption checked={exportsAll} disabled={false} label={EXPORT_ALL_LABEL} onToggle={toggleExportAll} />
        </div>
      )}
    </ModalTitledPanel>
  )
}
