import type { BankImportProgress, BankRangeImport } from '@/api/bank-sync'
import { ProgressBar } from '@/components/progress/ProgressBar'
import { describeImportHeading } from '@/pages/accounts/detail/components/bank-link/status'

/**
 * How far an import has got: what it has found and how many of its windows are stored, as a bar that
 * eases out as it fills. A finished import reads as done and says how many items now wait for review,
 * since the count it found is only as fresh as the last read made while it ran
 */
export function ImportProgress({
  progress,
  waitingCount,
  range = null,
}: {
  progress: BankImportProgress

  /** How many new items wait for review on the link, from its latest read */
  waitingCount: number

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
          {done
            ? `${waitingCount > 0 ? `${waitingCount.toLocaleString()} waiting for review` : 'Nothing new since the last sync'} · Done`
            : `${progress.items_found} found · ${progress.windows_done} of ${progress.windows_total}`}
        </span>
      }
      fraction={fraction}
      value={{ now: progress.windows_done, max: progress.windows_total }}
      note="Everything found waits for your review."
    />
  )
}
