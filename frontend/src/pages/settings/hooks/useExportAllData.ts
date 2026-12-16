import { useState } from 'react'
import { useDataExport, type DataExportRange } from '@/api/user'
import type { ModalLevel } from '@/components/modal/Shell'
import { useExportProgress } from '@/hooks/useExportProgress'
import { useTodayYmd } from '@/hooks/useTodayYmd'
import { getDataExportFilename } from '@/pages/settings/utils/dataExport'
import { getDownloadFailureMessage } from '@/utils/downloadFailure'
import { saveBlobAsFile } from '@/utils/downloadFile'
import { LOADING_ANIMATION_MIN_MS } from '@/utils/timing'

/**
 * Downloads what the user owns in a date range as one ZIP of CSV files, named for the range, with the
 * progress the dialogue shows in place of its fields while the parts arrive
 *
 * The settings page owns the dialogue and the download, so the download finishes after a phone's list of
 * sections holding its button gives way to a section. The dialogue goes back to its fields on a failure, with the server's reason
 * shown in it, and closes once the file is saved or the export is cancelled. A cancelled export shows no
 * reason. A range too large for the copy offered before deleting the profile brings the dialogue back the same way.
 * `dialogueKey` changes on each opening, so the dialogue starts from all time every time. Opened
 * for the copy offered before deleting the profile, the dialogue hands its range to `onLeavingRange` and
 * closes, since that copy needs an identity check first
 *
 * @param onLeavingRange - Starts the copy offered before deleting the profile with the chosen range
 * @param leavingRefusal - Why the copy offered before deleting the profile was last refused as too large, a fresh
 *   object for each refusal
 */
export function useExportAllData(
  onLeavingRange: (range: DataExportRange) => void,
  leavingRefusal: { reason: string } | null,
) {
  const dataExport = useDataExport({ minimumPendingMs: LOADING_ANIMATION_MIN_MS })
  const exportProgress = useExportProgress()
  const today = useTodayYmd()
  const [dialogue, setDialogue] = useState<{ key: number; level: ModalLevel; open: boolean; leaving: boolean }>({
    key: 0,
    level: 'page',
    open: false,
    leaving: false,
  })
  const [error, setError] = useState<string | null>(null)

  /** Opens the dialogue, above another dialogue when it is asked from inside one */
  function openDialogue(level: ModalLevel, { leaving = false }: { leaving?: boolean } = {}) {
    setError(null)
    setDialogue((current) => ({ key: current.key + 1, level, open: true, leaving }))
  }

  /**
   * Brings the dialogue back with the reason the copy offered before deleting the profile was refused, keeping the
   * range chosen in it, so the range can be shortened and the copy started again
   */
  function showLeavingRefusal(reason: string) {
    setError(reason)
    // A copy resumed after a provider sign-in finds the dialogue never opened on this page, so it opens on the page
    setDialogue((current) =>
      current.key === 0
        ? { key: 1, level: 'page', open: true, leaving: true }
        : { ...current, open: true, leaving: true },
    )
  }

  // Each new refusal brings the dialogue back once, while the page renders
  const [shownRefusal, setShownRefusal] = useState(leavingRefusal)
  if (leavingRefusal !== shownRefusal) {
    setShownRefusal(leavingRefusal)
    if (leavingRefusal) showLeavingRefusal(leavingRefusal.reason)
  }

  function closeDialogue() {
    setDialogue((current) => ({ ...current, open: false }))
  }

  function exportRange(range: DataExportRange) {
    if (dialogue.leaving) {
      closeDialogue()
      onLeavingRange(range)
      return
    }
    setError(null)
    const tracking = exportProgress.begin()
    dataExport.mutate(
      { range, tracking },
      {
        onSuccess: (file) => {
          saveBlobAsFile(file, getDataExportFilename(today, range))
          closeDialogue()
        },
        onError: (exportError) => {
          if (!tracking.signal.aborted) setError(getDownloadFailureMessage(exportError))
        },
        onSettled: () => exportProgress.end(tracking),
      },
    )
  }

  function cancelExport() {
    exportProgress.cancel()
    closeDialogue()
  }

  return {
    dialogueKey: dialogue.key,
    dialogueLevel: dialogue.level,
    dialogueOpen: dialogue.open,
    openDialogue,
    closeDialogue,
    exportRange,
    cancelExport,
    error,
    clearError: () => setError(null),
    isExporting: exportProgress.progress !== null,
    progress: exportProgress.progress,
  }
}
