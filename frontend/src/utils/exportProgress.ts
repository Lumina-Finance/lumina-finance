/** Says why the page has to stay open, since leaving it stops the export */
export const EXPORT_KEEP_OPEN_NOTE = 'Please keep this page open until the file saves.'

/** Names the action that stops a running export */
export const CANCEL_EXPORT_LABEL = 'Cancel export'

/** Where a running export stands, as its progress bar shows it */
export type ExportProgressState = {
  /** When the person started the export, in milliseconds since the epoch */
  startedAt: number
  /** When the latest part arrived, or the export started before any did, in milliseconds since the epoch */
  updatedAt: number
  /** How many rows have arrived so far */
  rowsDone: number
  /** How many rows the export holds, or null until the first part says */
  rowsTotal: number | null
}

const MINUTE_MS = 60_000

/**
 * Returns the share of the export that has arrived, from 0 to 1, or null while no part has said how
 * large the export is. An export of nothing counts as whole
 */
export function getExportFraction({ rowsDone, rowsTotal }: ExportProgressState): number | null {
  if (rowsTotal === null) return null
  if (rowsTotal === 0) return 1
  return Math.min(rowsDone / rowsTotal, 1)
}

/**
 * Returns the whole percentage shown beside the bar, rounded down so it reads 100% only once every row
 * has arrived
 */
export function getExportPercent(state: ExportProgressState): number | null {
  const fraction = getExportFraction(state)
  return fraction === null ? null : Math.floor(fraction * 100)
}

/**
 * Says how long the export has left, worked out from how fast the rows so far arrived, or null until a
 * row has arrived to go by or once every row has
 *
 * The time is rounded up to the whole minute, so the line stays calm as parts arrive at different speeds
 * and never promises the file sooner than it comes
 *
 * @param state - Where the export stands
 * @param now - The current time, in milliseconds since the epoch
 */
export function describeExportTimeLeft(state: ExportProgressState, now: number): string | null {
  const { rowsDone, rowsTotal, startedAt } = state
  if (rowsTotal === null || rowsDone <= 0 || rowsDone >= rowsTotal) return null
  const elapsed = Math.max(now - startedAt, 0)
  const left = (elapsed * (rowsTotal - rowsDone)) / rowsDone
  if (left < MINUTE_MS) return 'Less than a minute left'
  const minutes = Math.ceil(left / MINUTE_MS)
  return minutes === 1 ? 'About 1 minute left' : `About ${minutes} minutes left`
}
