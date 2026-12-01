import { useEffect, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import {
  describeExportTimeLeft,
  getExportFraction,
  getExportPercent,
  type ExportProgressState,
} from '@/utils/exportProgress'
import { CONTENT_EASE_CURVE } from '@/utils/widthEase'

// The bar never draws empty once rows arrive, so an export that has only begun still shows where it fills
const MIN_FILL_PERCENT = 4
const FILL_TRANSITION = { duration: 0.45, ease: CONTENT_EASE_CURVE } as const

// The time left is worked out again this often between parts, so it keeps pace with a slow part
const TIME_LEFT_REFRESH_MS = 5_000

/**
 * How far an export has got: its rows so far out of the whole, a bar that fills as parts arrive with a
 * light band crossing it while the export runs, and the time left. Before the first part says how large
 * the export is, the band crosses an empty bar under "Preparing your export"
 */
export function ExportProgress({ progress }: { progress: ExportProgressState }) {
  const prefersReducedMotion = useReducedMotion()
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
  const heading = preparing
    ? 'Preparing your export'
    : `${progress.rowsDone.toLocaleString()} of ${(progress.rowsTotal ?? 0).toLocaleString()} rows`

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
        <span role="status" style={{ color: 'var(--app-text)' }}>
          {heading}
        </span>
        {percent !== null && (
          <span className="tabular-nums" style={{ color: 'var(--app-text-muted)' }}>
            {percent}%
          </span>
        )}
      </div>
      <div
        className="relative h-1.5 overflow-hidden rounded-full"
        style={{ background: 'color-mix(in srgb, var(--app-accent) 18%, transparent)' }}
        role="progressbar"
        aria-label="Export"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        aria-valuetext={preparing ? 'Preparing your export' : `${percent}%`}
      >
        {preparing ? (
          <span
            className="app-export-sweep absolute inset-y-0 left-0 w-1/4 rounded-full"
            style={{ background: 'color-mix(in srgb, var(--app-accent) 60%, transparent)' }}
            aria-hidden
          />
        ) : (
          <motion.div
            className="relative h-full overflow-hidden rounded-full"
            style={{ background: 'var(--app-accent)' }}
            initial={false}
            animate={{ width: `${Math.max(fraction * 100, MIN_FILL_PERCENT)}%` }}
            transition={prefersReducedMotion ? { duration: 0 } : FILL_TRANSITION}
          >
            <span
              className="app-export-sweep absolute inset-y-0 left-0 w-1/4"
              style={{
                background:
                  'linear-gradient(90deg, transparent, color-mix(in srgb, white 45%, transparent), transparent)',
              }}
              aria-hidden
            />
          </motion.div>
        )}
      </div>
      <p className="text-xs" style={{ color: 'var(--app-text-muted)' }}>
        {fraction === 1 ? 'Saving your file' : (timeLeft ?? 'Working out the time left')}
      </p>
    </div>
  )
}
