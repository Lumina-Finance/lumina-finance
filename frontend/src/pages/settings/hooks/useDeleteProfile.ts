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
import { useTodayYmd } from '@/hooks/useTodayYmd'
import { useToast } from '@/hooks/useToast'
import { useProviderReauth } from '@/pages/settings/hooks/useProviderReauth'
import { getDataExportFilename, isStepUpRefusal } from '@/pages/settings/utils/dataExport'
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
  const dataExport = useDataExportBeforeDeleting({ minimumPendingMs: LOADING_ANIMATION_MIN_MS })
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
    navigate(location.pathname, { replace: true, state: null })

    deleteProfile()
      .then(finish)
      .catch((resumeError: Error) => {
        setResuming(false)
        setError(resumeError.message || 'Oops, something went wrong. Please try again.')
      })
  }, [location.state, location.pathname, navigate, finish])

  /** Saves the copy of the user's data once the identity check has passed, rejecting with what the check or the export refused */
  const { mutateAsync: downloadExport } = dataExport
  const saveExport = useCallback(
    async (range: DataExportRange, credentials?: StepUpCredentials) => {
      const file = await downloadExport({ range, stepUp: credentials })
      saveBlobAsFile(file, getDataExportFilename(today, range))
    },
    [downloadExport, today],
  )

  // A passwordless reauth returns here to finish the export, then clears the state so a reload does not
  // run it again
  const resumeExportRef = useRef(false)
  useEffect(() => {
    if (resumeExportRef.current) return
    const navState = location.state as { resumeExportBeforeDeleting?: DataExportRange } | null
    if (!navState?.resumeExportBeforeDeleting) return
    resumeExportRef.current = true
    navigate(location.pathname, { replace: true, state: null })

    saveExport(navState.resumeExportBeforeDeleting).catch((exportError: unknown) =>
      showToast({ status: 'error', text: getDownloadFailureMessage(exportError) }),
    )
  }, [location.state, location.pathname, navigate, saveExport, showToast])

  const startExport = (range: DataExportRange) => {
    setExportRange(range)
    if (hasPassword) {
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
      if (isStepUpRefusal(exportError)) throw exportError
      showToast({ status: 'error', text: getDownloadFailureMessage(exportError) })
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
      exporting: dataExport.isPending,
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
