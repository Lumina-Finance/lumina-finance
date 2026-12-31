import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import {
  deleteProfile,
  useDataExportBeforeDeleting,
  type DataExportRange,
  type ProfileDeletionResult,
} from '@/api/user'
import type { StepUpCredentials } from '@/components/two-factor/StepUpModal'
import { useAuth } from '@/hooks/useAuth'
import { useExportProgress } from '@/hooks/useExportProgress'
import { useProgressHeldWhileClosing } from '@/hooks/useProgressHeldWhileClosing'
import { useTodayYmd } from '@/hooks/useTodayYmd'
import { useToast } from '@/hooks/useToast'
import { useProviderReauth } from '@/pages/settings/hooks/useProviderReauth'
import { getDataExportFilename, isRangeRefusal, isStepUpRefusal } from '@/pages/settings/utils/dataExport'
import { getEndOtherSessionsBlockedReason } from '@/pages/settings/utils/endOtherSessions'
import { getDownloadFailureMessage } from '@/utils/downloadFailure'
import { saveBlobAsFile } from '@/utils/downloadFile'
import { noteProfileDeleted } from '@/utils/profileDeletedNotice'
import { formatDeletionDateAfterWait, formatDeletionDueDate } from '@/utils/profileDeletion'
import { LOADING_ANIMATION_MIN_MS } from '@/utils/timing'

/**
 * Drives Delete profile: the dialogue the user types "delete" in, then the identity check, then the sign-out
 *
 * An account with a password confirms in the step-up. A passwordless account re-confirms with a linked
 * provider instead and returns here, where the deletion finishes. Once the server answers, the app signs
 * out locally and lands on the sign-in screen. Signing out also drops this browser's saved copy
 *
 * The copy of their data the dialogue offers is behind an identity check of its own, the same one, so
 * the deletion that follows asks again. A passwordless account returns from its provider to a download
 * that starts by itself, and the dialogue stays closed
 *
 * Where a wait applies, the deletion only schedules, and the sign-in screen names the date the server
 * answered with. The dialogue names the date the wait would end on, from the wait alone
 *
 * @param hasPassword - Whether the account confirms with a password rather than a linked provider
 * @param waitSeconds - Seconds a deletion waits, 0 when it runs at once
 */
export function useDeleteProfile(hasPassword: boolean, waitSeconds: number) {
  const location = useLocation()
  const navigate = useNavigate()
  const { user, logout } = useAuth()
  const reauth = useProviderReauth()
  const [dialogueOpen, setDialogueOpen] = useState(false)
  // Counts the openings, so each one starts a fresh dialogue that asks for the word again
  const [openings, setOpenings] = useState(0)
  const [stepUpOpen, setStepUpOpen] = useState(false)
  // A provider sign-in returns here with the deletion to finish, so the page opens already busy
  const [resuming, setResuming] = useState(
    () => (location.state as { resumeDeleteProfile?: boolean } | null)?.resumeDeleteProfile === true,
  )
  const [error, setError] = useState<string | null>(null)
  const [exportStepUpOpen, setExportStepUpOpen] = useState(false)
  // The days the copy keeps, chosen in the export dialogue before the identity check asks for the password
  const [exportRange, setExportRange] = useState<DataExportRange>({})
  // Why the copy's range was refused as too large, a fresh object each time, so the export dialogue comes back to show it
  const [rangeRefusal, setRangeRefusal] = useState<{ reason: string } | null>(null)
  const dataExport = useDataExportBeforeDeleting({ minimumPendingMs: LOADING_ANIMATION_MIN_MS })
  const exportProgress = useExportProgress()
  // The identity check turns into the export's progress as soon as it is submitted, reading "Preparing your
  // export" until the first part says how large the export is, and keeps that progress while it closes
  const liveStepUpProgress = exportStepUpOpen ? exportProgress.progress : null
  // The identity check closes on every ending except a refused password. So the check keeps the last progress,
  // and its fields never flash in the render between the export ending and the check closing. A refused
  // password clears it instead, so the check's fields come back with the refusal to be retried
  const stepUpProgress = useProgressHeldWhileClosing(liveStepUpProgress, false)
  const { showToast } = useToast()
  const today = useTodayYmd()

  const scheduledFor = waitSeconds > 0 ? formatDeletionDateAfterWait(waitSeconds, user?.tz) : null

  // Signing out takes the app to the sign-in screen. That screen reads the notice and shows the deletion
  // message, with the date the server scheduled when there is one
  const finish = useCallback(
    async ({ deletion_due_at }: ProfileDeletionResult) => {
      noteProfileDeleted(deletion_due_at ? formatDeletionDueDate(deletion_due_at, user?.tz) : null)
      await logout()
    },
    [logout, user?.tz],
  )

  // A passwordless reauth returns here to finish the deletion, then clears the state so a reload does
  // not run it again
  const resumeRef = useRef(false)
  useEffect(() => {
    if (resumeRef.current) return
    const navState = location.state as { resumeDeleteProfile?: boolean } | null
    if (!navState?.resumeDeleteProfile) return
    resumeRef.current = true
    navigate({ pathname: location.pathname, hash: location.hash }, { replace: true, state: null })

    deleteProfile()
      .then(finish)
      .catch((resumeError: Error) => {
        setResuming(false)
        setError(resumeError.message || 'Oops, something went wrong. Please try again.')
      })
  }, [location.state, location.pathname, location.hash, navigate, finish])

  /**
   * Saves the copy of the user's data once the identity check has passed, rejecting with what the check or
   * the export refused. The progress shows until the file saves or the export fails or is cancelled
   */
  const { mutateAsync: downloadExport } = dataExport
  const { begin: beginProgress, end: endProgress } = exportProgress
  const saveExport = useCallback(
    async (range: DataExportRange, credentials?: StepUpCredentials) => {
      const tracking = beginProgress()
      try {
        const file = await downloadExport({ range, stepUp: credentials, tracking })
        saveBlobAsFile(file, getDataExportFilename(today, range))
      } catch (exportError) {
        // A cancelled export ends quietly, since the person stopped it
        if (tracking.signal.aborted) return
        throw exportError
      } finally {
        endProgress(tracking)
      }
    },
    [beginProgress, downloadExport, endProgress, today],
  )

  // A passwordless reauth returns here to finish the export, then clears the state so a reload does not
  // run it again
  const resumeExportRef = useRef(false)
  useEffect(() => {
    if (resumeExportRef.current) return
    const navState = location.state as { resumeExportBeforeDeleting?: DataExportRange } | null
    if (!navState?.resumeExportBeforeDeleting) return
    resumeExportRef.current = true
    navigate({ pathname: location.pathname, hash: location.hash }, { replace: true, state: null })

    saveExport(navState.resumeExportBeforeDeleting).catch((exportError: unknown) => {
      const reason = getDownloadFailureMessage(exportError)
      if (isRangeRefusal(exportError)) setRangeRefusal({ reason })
      else showToast({ status: 'error', text: reason })
    })
  }, [location.state, location.pathname, location.hash, navigate, saveExport, showToast])

  const startExport = (range: DataExportRange) => {
    setExportRange(range)
    if (hasPassword) {
      stepUpProgress.clear()
      setExportStepUpOpen(true)
    } else {
      reauth.start({ kind: 'export-before-deleting', range })
    }
  }

  const verifyExport = async (credentials: StepUpCredentials) => {
    try {
      await saveExport(exportRange, credentials)
    } catch (exportError) {
      // A refused password stays in the identity check to be retried. Anything else means no file was made
      if (isStepUpRefusal(exportError)) {
        stepUpProgress.clear()
        throw exportError
      }
      const reason = getDownloadFailureMessage(exportError)
      // A range too large to serve goes back to the dates, where it can be shortened
      if (isRangeRefusal(exportError)) setRangeRefusal({ reason })
      else showToast({ status: 'error', text: reason })
    }
    setExportStepUpOpen(false)
  }

  const open = () => {
    setError(null)
    setOpenings((count) => count + 1)
    setDialogueOpen(true)
  }

  /** The user typed "delete", so the identity check comes next */
  const confirmTyped = () => {
    setDialogueOpen(false)
    if (hasPassword) {
      setStepUpOpen(true)
    } else {
      reauth.start({ kind: 'delete-profile' })
    }
  }

  const verify = async (credentials: StepUpCredentials) => {
    const result = await deleteProfile(credentials)
    setStepUpOpen(false)
    await finish(result)
  }

  return {
    dialogueOpen,
    dialogueKey: openings,
    scheduledFor,
    open,
    cancel: () => setDialogueOpen(false),
    confirmTyped,
    stepUpOpen,
    closeStepUp: () => setStepUpOpen(false),
    verify,
    exportCopy: {
      stepUpOpen: exportStepUpOpen,
      start: startExport,
      verify: verifyExport,
      closeStepUp: () => setExportStepUpOpen(false),
      rangeRefusal,
      // The progress the identity check shows in place of its fields from the moment it is submitted
      stepUpProgress: stepUpProgress.shown,
      // The progress of an export a provider sign-in resumed. No identity check is on screen for it
      resumedProgress: exportStepUpOpen ? null : exportProgress.progress,
      cancel: () => {
        exportProgress.cancel()
        setExportStepUpOpen(false)
      },
    },
    reauth,
    leaving: reauth.busySlug !== null,
    // True while the deletion a provider sign-in resumed is on its way to the server
    resuming,
    // Confirming takes what signing out of other devices takes, so it is held off for the same accounts
    blockedReason: getEndOtherSessionsBlockedReason(hasPassword, reauth.linkedProviderCount),

    // True while an account with no password can't yet be told whether a provider can confirm it
    isWaitingForProviders: !hasPassword && !reauth.isReady,
    error,
  }
}
