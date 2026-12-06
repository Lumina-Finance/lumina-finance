import { useCallback, useEffect, useRef, useState } from 'react'
import type { ExportTracking } from '@/api/shared/exportParts'
import type { ExportProgressState } from '@/utils/exportProgress'

/**
 * Holds where a running export stands, for its progress bar, and lets the person cancel it
 *
 * `begin` starts a fresh export and returns what its request needs: a signal that cancelling, starting
 * another export or leaving the page aborts, and the callback each part reports to. `end` clears the
 * progress once that export has finished or failed. A cancelled export's signal is aborted, so its
 * caller can tell a cancel from a failure and show no failure message
 *
 * @returns The progress while an export runs, null otherwise, and the calls that start, end and cancel one
 */
export function useExportProgress() {
  const [progress, setProgress] = useState<ExportProgressState | null>(null)
  const controllerRef = useRef<AbortController | null>(null)

  useEffect(() => () => controllerRef.current?.abort(), [])

  const begin = useCallback((): ExportTracking => {
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    const startedAt = Date.now()
    setProgress({ startedAt, updatedAt: startedAt, rowsDone: 0, rowsTotal: null })
    return {
      signal: controller.signal,
      onProgress: ({ rowsDone, rowsTotal }) => {
        if (controllerRef.current !== controller) return
        const updatedAt = Date.now()
        setProgress((current) => current && { ...current, updatedAt, rowsDone, rowsTotal })
      },
    }
  }, [])

  // An export cancelled or replaced already gave way to the next, so its late ending leaves that one alone
  const end = useCallback((tracking: ExportTracking) => {
    if (controllerRef.current?.signal !== tracking.signal) return
    controllerRef.current = null
    setProgress(null)
  }, [])

  const cancel = useCallback(() => {
    controllerRef.current?.abort()
    controllerRef.current = null
    setProgress(null)
  }, [])

  return { progress, begin, end, cancel }
}
