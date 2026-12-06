import { useState } from 'react'
import type { ExportProgressState } from '@/utils/exportProgress'

/**
 * Decides what a modal keeps of its export's progress after a render
 *
 * The latest progress is kept while the export runs. An export that ends while the modal stays open, such
 * as a failure that goes back to the question with its reason, drops what was kept, so a later close never
 * shows that export again. An export that ends as the modal closes keeps its last progress
 *
 * @param progress - Where the export stands, or null once it has ended
 * @param open - Whether the modal is open
 * @param held - What the modal kept until now
 * @returns What the modal keeps from now
 */
export function nextHeldProgress(
  progress: ExportProgressState | null,
  open: boolean,
  held: ExportProgressState | null,
): ExportProgressState | null {
  if (progress !== null) return progress
  return open ? null : held
}

/**
 * Keeps showing an export's last progress while its modal closes, so the modal leaves as it looked
 * rather than going blank or back to the question that started it. An export that ended while the modal
 * stayed open keeps nothing, so a failure goes back to the question with its reason, and closing it
 * afterwards shows the question as it leaves
 *
 * @param progress - Where the export stands, or null once it has ended
 * @param open - Whether the modal is open
 * @returns The progress to draw, and `clear`. The last progress shown stays until `clear` runs, once the
 *   modal has gone or opens afresh
 */
export function useProgressHeldWhileClosing(progress: ExportProgressState | null, open: boolean) {
  const [held, setHeld] = useState<ExportProgressState | null>(null)
  const next = nextHeldProgress(progress, open, held)
  if (next !== held) setHeld(next)
  return { shown: progress ?? next, clear: () => setHeld(null) }
}
