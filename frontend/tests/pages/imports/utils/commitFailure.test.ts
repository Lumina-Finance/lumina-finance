/**
 * Covers what is kept and what is dropped after an import stops, which decides whether the overlay
 * offers to run the commit again or sends the user back to the mapping steps
 */
import { describe, expect, it } from 'vitest'
import { ApiError } from '@/api/auth/errors'
import { ImportRunError } from '@/api/import-runs'
import { getImportCommitFailure } from '@/pages/imports/utils'
import { MIGRATE_WORDING } from '@/pages/imports/utils/flowWording'

const RUN_ID = 'run_1'

/**
 * Builds the error a stopped commit throws, wrapping the status the server answered with
 */
function commitError(status: number, message = 'Import failed.') {
  return new ImportRunError(message, 'commit', RUN_ID, {
    cause: new ApiError(message, status),
  })
}

describe('what is left after an import stops', () => {
  it('keeps the staged file when a server fault stopped the commit', () => {
    const failure = getImportCommitFailure(commitError(503, 'Oops, something went wrong. Please try again.'), false)

    expect(failure.retryableRunId).toBe(RUN_ID)
    expect(failure.discardableRunId).toBeNull()
    expect(failure.message).toBe('Oops, something went wrong. Please try again.')
  })

  // The run is held for the length of the write, so a second commit arriving during the first is
  // refused. Committing again once it finishes answers with what that first commit wrote
  it('keeps the staged file when a commit is already running', () => {
    const failure = getImportCommitFailure(commitError(409, 'This import is already being worked on'), false)

    expect(failure.retryableRunId).toBe(RUN_ID)
    expect(failure.discardableRunId).toBeNull()
  })

  it('drops the staged file when the server refused the file itself', () => {
    const failure = getImportCommitFailure(commitError(422, 'Invalid amount: $2.00'), false)

    expect(failure.retryableRunId).toBeNull()
    expect(failure.discardableRunId).toBe(RUN_ID)
    expect(failure.message).toBe('Invalid amount: $2.00')
  })

  it('drops the staged file when the run is gone', () => {
    const failure = getImportCommitFailure(commitError(404, 'Import run not found'), false)

    expect(failure.retryableRunId).toBeNull()
    expect(failure.discardableRunId).toBe(RUN_ID)
  })

  it('keeps the staged file when the connection dropped rather than the server answering', () => {
    const failure = getImportCommitFailure(
      new ImportRunError('Failed to fetch', 'commit', RUN_ID, { cause: new TypeError('Failed to fetch') }),
      false,
    )

    expect(failure.retryableRunId).toBe(RUN_ID)
  })

  it('has nothing to keep or drop when staging stopped, since the run is already gone', () => {
    const failure = getImportCommitFailure(
      new ImportRunError('Account is archived', 'staging', null, { cause: new ApiError('Account is archived', 422) }),
      false,
    )

    expect(failure.retryableRunId).toBeNull()
    expect(failure.discardableRunId).toBeNull()
  })
})

describe('what the user is told after stopping an import', () => {
  it('says nothing was written when they stopped it before the commit', () => {
    const failure = getImportCommitFailure(new ImportRunError('The operation was aborted', 'staging', null), true)

    expect(failure.message).toBe('Import stopped, and nothing was added to your ledger.')
  })

  it('says the write may have finished when they stopped it during the commit', () => {
    const failure = getImportCommitFailure(new ImportRunError('The operation was aborted', 'commit', RUN_ID), true)

    expect(failure.message).toBe(
      'Import stopped while it was being written. Check your transactions before importing again.',
    )
  })
})

describe('what the user is told after stopping a migration', () => {
  it('says nothing was added when they stopped it before the commit', () => {
    const failure = getImportCommitFailure(
      new ImportRunError('The operation was aborted', 'staging', null),
      true,
      MIGRATE_WORDING,
    )

    expect(failure.message).toBe('Migration stopped, and nothing was added to your ledger.')
  })

  it('says to check their transactions before migrating again when they stopped it during the commit', () => {
    const failure = getImportCommitFailure(
      new ImportRunError('The operation was aborted', 'commit', RUN_ID),
      true,
      MIGRATE_WORDING,
    )

    expect(failure.message).toBe(
      'Migration stopped while it was being written. Check your transactions before migrating again.',
    )
  })
})

describe("whether the message is the backend's own English reason", () => {
  function refused(detail?: string) {
    return new ImportRunError('Account is archived', 'commit', RUN_ID, {
      cause: new ApiError('Account is archived', 422, { detail }),
    })
  }

  it('is true when the server explained the refusal, however the error was wrapped', () => {
    expect(getImportCommitFailure(refused('Account is archived'), false).isServerReason).toBe(true)
    expect(
      getImportCommitFailure(new ApiError('Account is archived', 422, { detail: 'Account is archived' }), false)
        .isServerReason,
    ).toBe(true)
  })

  it("is false for wording the app wrote, since that reads in the page's language", () => {
    expect(getImportCommitFailure(refused(undefined), false).isServerReason).toBe(false)
    expect(
      getImportCommitFailure(
        new ImportRunError('Failed to fetch', 'commit', RUN_ID, { cause: new TypeError('Failed to fetch') }),
        false,
      ).isServerReason,
    ).toBe(false)
    expect(getImportCommitFailure(new ApiError('Session expired', 401), false).isServerReason).toBe(false)
  })

  it('is false when the user stopped the import, even if the server had answered', () => {
    expect(getImportCommitFailure(refused('Account is archived'), true).isServerReason).toBe(false)
  })
})
