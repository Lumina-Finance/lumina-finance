import { ApiError } from '@/api/auth/errors'
import { ImportRunError, isImportCommitWorthRepeating } from '@/api/import-runs'
import { IMPORT_WORDING, type FlowWording } from '@/pages/imports/utils/flowWording'
import { getImportFailureMessage } from '@/utils/importFailure'

// What the user is told after stopping an import themselves, which reads differently either side of
// the commit: before it nothing has been written, and during it the write may already have finished
const getStoppedWhileStagingMessage = ({ nounCapital }: FlowWording) =>
  `${nounCapital} stopped, and nothing was added to your ledger.`
const getStoppedWhileCommittingMessage = ({ nounCapital, gerund }: FlowWording) =>
  `${nounCapital} stopped while it was being written. Check your transactions before ${gerund} again.`

/** What is left of an import that stopped, and what the user is told about it */
export interface ImportCommitFailure {
  message: string

  /** Whether the message is the backend's own explanation, which stays English, rather than wording the app wrote */
  isServerReason: boolean

  /** The staged file still worth committing again, absent when repeating cannot help */
  retryableRunId: string | null

  /** A staged file that will never commit, so nothing is waiting on it being kept */
  discardableRunId: string | null
}

/**
 * Works out what to show and what to keep after an import stopped
 *
 * A file the server refused for its own contents will be refused again however many times it is
 * sent, so its run is dropped rather than offered as something to retry. Anything else keeps the
 * file staged, which is what makes a second attempt cost one request rather than the whole upload
 *
 * @param error - What the attempt threw
 * @param cancelled - Whether the user stopped it rather than it failing on its own
 * @param wording - The words of the page the import ran on
 */
export function getImportCommitFailure(
  error: unknown,
  cancelled: boolean,
  wording: FlowWording = IMPORT_WORDING,
): ImportCommitFailure {
  const runId = error instanceof ImportRunError ? error.runId : null
  const worthRepeating = runId !== null && isImportCommitWorthRepeating(error)
  const stoppedDuringCommit = error instanceof ImportRunError && error.phase === 'commit'

  const cause = error instanceof Error && error.cause !== undefined ? error.cause : error
  return {
    isServerReason: !cancelled && cause instanceof ApiError && Boolean(cause.detail),
    message: cancelled
      ? stoppedDuringCommit
        ? getStoppedWhileCommittingMessage(wording)
        : getStoppedWhileStagingMessage(wording)
      : getImportFailureMessage(error, `${wording.nounCapital} failed.`),
    retryableRunId: worthRepeating ? runId : null,
    discardableRunId: worthRepeating ? null : runId,
  }
}
