import { useEffect, useState } from 'react'
import { ProgressBar } from '@/components/progress/ProgressBar'
import {
  describeExportTimeLeft,
  getExportFraction,
  getExportPercent,
  type ExportProgressState,
} from '@/utils/exportProgress'

// The time left is worked out again this often between parts, so it keeps pace with a slow part
const TIME_LEFT_REFRESH_MS = 5_000

/**
 * How far an export has got: its rows so far out of the whole, a bar that fills as parts arrive with a
 * light band crossing it while the export runs, and the time left. Before the first part says how large
 * the export is, the band crosses an empty bar under "Preparing your export"
 */
export function ExportProgress({ progress }: { progress: ExportProgressState }) {
  const [tickedAt, setTickedAt] = useState(() => Date.now())
  const fraction = getExportFraction(progress)
  const percent = getExportPercent(progress)
  const preparing = fraction === null

  useEffect(() => {
    const timer = setInterval(() => setTickedAt(Date.now()), TIME_LEFT_REFRESH_MS)
    return () => clearInterval(timer)
  }, [])

  // A part that has just arrived is newer than the last tick, so the time left counts from it
  const timeLeft = describeExportTimeLeft(progress, Math.max(tickedAt, progress.updatedAt))

  return (
    <ProgressBar
      label="Export"
      color="var(--app-accent)"
      heading={
        preparing
          ? 'Preparing your export'
          : `${progress.rowsDone.toLocaleString()} of ${(progress.rowsTotal ?? 0).toLocaleString()} rows`
      }
      detail={
        percent !== null && (
          <span className="tabular-nums" style={{ color: 'var(--app-text-muted)' }}>
            {percent}%
          </span>
        )
      }
      fraction={fraction}
      value={{ now: percent ?? undefined, max: 100, text: preparing ? 'Preparing your export' : `${percent}%` }}
      swept
      announced
      note={fraction === 1 ? 'Saving your file' : (timeLeft ?? 'Working out the time left')}
    />
  )
}
