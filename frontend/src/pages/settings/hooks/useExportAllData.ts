import { useState } from 'react'
import { useDataExport, type DataExportRange } from '@/api/user'
import type { ModalLevel } from '@/components/modal/Shell'
import { useTodayYmd } from '@/hooks/useTodayYmd'
import { getDataExportFilename } from '@/pages/settings/utils/dataExport'
import { getDownloadFailureMessage } from '@/utils/downloadFailure'
import { saveBlobAsFile } from '@/utils/downloadFile'
import { LOADING_ANIMATION_MIN_MS } from '@/utils/timing'

/**
 * Downloads what the user owns in a date range as one ZIP of CSV files, named for the range
 *
 * The settings page owns the dialogue and the download, so the download finishes after the compact menu
 * holding its button closes. The dialogue stays open on a failure, with the server's reason shown in it,
 * and closes once the file is saved. `dialogueKey` changes on each opening, so the dialogue starts from
 * all time every time. Opened for the copy offered before deleting the profile, the dialogue hands its
 * range to `onLeavingRange` and closes, since that copy needs an identity check first
 *
 * @param onLeavingRange - Starts the copy offered before deleting the profile with the chosen range
 */
export function useExportAllData(onLeavingRange: (range: DataExportRange) => void) {
  const dataExport = useDataExport({ minimumPendingMs: LOADING_ANIMATION_MIN_MS })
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
    dataExport.mutate(range, {
      onSuccess: (file) => {
        saveBlobAsFile(file, getDataExportFilename(today, range))
        closeDialogue()
      },
      onError: (exportError) => setError(getDownloadFailureMessage(exportError)),
    })
  }

  return {
    dialogueKey: dialogue.key,
    dialogueLevel: dialogue.level,
    dialogueOpen: dialogue.open,
    openDialogue,
    closeDialogue,
    exportRange,
    error,
    clearError: () => setError(null),
    isExporting: dataExport.isPending,
  }
}
