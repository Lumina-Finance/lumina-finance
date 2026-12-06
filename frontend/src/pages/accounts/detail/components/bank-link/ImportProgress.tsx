import type { BankImportProgress, BankRangeImport } from '@/api/bank-sync'
import { ProgressBar } from '@/components/progress/ProgressBar'
import { describeImportHeading } from '@/pages/accounts/detail/components/bank-link/status'

/**
 * How far an import has got: what it has found and how many of its windows are stored, as a bar that
 * eases out as it fills. A finished import reads as done
 */
export function ImportProgress({
  progress,
  range = null,
}: {
  progress: BankImportProgress

  /** The date range import running on the link, for the heading to name, null while none runs */
  range?: BankRangeImport | null
}) {
  const done = progress.state === 'complete'
  const fraction = progress.windows_total === 0 ? 0 : progress.windows_done / progress.windows_total

  return (
    <ProgressBar
      label="Import"
      color="var(--app-bank)"
      heading={describeImportHeading(progress, range)}
      detail={
        <span className="text-xs tabular-nums" style={{ color: 'var(--app-text-muted)' }}>
          {progress.items_found} found · {done ? 'Done' : `${progress.windows_done} of ${progress.windows_total}`}
        </span>
      }
      fraction={fraction}
      value={{ now: progress.windows_done, max: progress.windows_total }}
      note="Everything found waits for your review."
    />
  )
}
