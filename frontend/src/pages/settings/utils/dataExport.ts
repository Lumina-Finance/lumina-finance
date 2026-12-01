import { ApiError } from '@/api/auth'
import { failedAfterFirstPart } from '@/api/shared/exportParts'
import type { DataExportRange } from '@/api/user'

/**
 * Names the downloaded archive after its range, or after the day it was made for all time, in the
 * user's profile timezone. The server names its download the same way
 *
 * @param today - The day as "YYYY-MM-DD"
 * @param range - The days the archive keeps
 */
export function getDataExportFilename(today: string, range: DataExportRange = {}): string {
  const { from, to } = range
  const days = from && to ? `${from}-to-${to}` : from ? `from-${from}` : to ? `until-${to}` : today
  return `lumina-finance-export-${days}.zip`
}

// The statuses the server answers an identity check with when it refuses the password or the factor, or
// has locked the account after too many tries
const STEP_UP_REFUSAL_STATUSES = new Set([400, 401, 403, 429])

/**
 * Says whether an export failed because the identity check was refused rather than because the file
 * could not be made. The check's dialogue shows a refusal so the user can try again
 */
export function isStepUpRefusal(error: unknown): boolean {
  // Only the first part carries the identity check, so a later part's failure never belongs to it
  return error instanceof ApiError && STEP_UP_REFUSAL_STATUSES.has(error.status) && !failedAfterFirstPart(error)
}
