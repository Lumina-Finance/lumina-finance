import { authenticatedRequest } from '@/api/client'
import { EXPORT_TIMEOUT_MS } from '@/api/shared/exportTimeout'
import { runWithMinimumPendingTime } from '@/api/utils/mutationFeedback'

/** Carries back the token a part answered with, so the server knows which part to make next */
const EXPORT_PART_HEADER = 'Export-Part'

/** Holds the token for the part after the one just answered, and is absent from the last part */
const EXPORT_NEXT_PART_HEADER = 'Export-Next-Part'

/** Holds the part's place in the export, 0 for the first, on every part */
const EXPORT_PART_INDEX_HEADER = 'Export-Part-Index'

/** Marks the last part. That part has no next token */
const EXPORT_LAST_PART_HEADER = 'Export-Last-Part'

/** Holds how many rows this part and the parts before it hold */
const EXPORT_ROWS_DONE_HEADER = 'Export-Rows-Done'

/** Holds how many rows the whole export holds */
const EXPORT_ROWS_TOTAL_HEADER = 'Export-Rows-Total'

/** How far an export has got once a part has arrived */
export type ExportPartsProgress = {
  rowsDone: number
  rowsTotal: number
}

/** What a caller showing an export's progress hands to the request that fetches it */
export type ExportTracking = {
  /** Stops the export between parts and inside the request in flight, such as when the person cancels it */
  signal: AbortSignal
  /** Told how far the export has got after each part */
  onProgress: (progress: ExportPartsProgress) => void
}

/**
 * Runs an export for its caller's mutation, pending for at least `minimumPendingMs`, and rejects with the
 * cancel's reason when the export was cancelled meanwhile
 *
 * The file can arrive before the pending time ends, so without this a cancel pressed in that window would
 * close the progress and then save the file anyway
 */
export async function runTrackedExport(
  minimumPendingMs: number,
  tracking: ExportTracking,
  fetchFile: () => Promise<Blob>,
): Promise<Blob> {
  const file = await runWithMinimumPendingTime(minimumPendingMs, fetchFile)
  tracking.signal.throwIfAborted()
  return file
}

// The errors thrown by a part after the first. The checks of the first part cannot have caused them
const failuresAfterFirstPart = new WeakSet<object>()

export type ExportPartsRequest = {
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  /** The body of the first part, and of every later part unless laterBody is given */
  body?: string
  /** The body of the parts after the first, such as one that no longer needs the step-up the first part spent */
  laterBody?: string
  /** Aborts the export between parts and inside the request in flight */
  signal?: AbortSignal
  /** Told how far the export has got after each part carrying its row counts */
  onProgress?: (progress: ExportPartsProgress) => void
}

/**
 * Reads how far the export has got from a part, or null when the part does not say, such as from a
 * server older than the counts
 */
function readProgress(response: Response): ExportPartsProgress | null {
  const rowsDone = readCount(response, EXPORT_ROWS_DONE_HEADER)
  const rowsTotal = readCount(response, EXPORT_ROWS_TOTAL_HEADER)
  if (rowsDone === null || rowsTotal === null) return null
  return { rowsDone: Math.min(rowsDone, rowsTotal), rowsTotal }
}

/** Reads a whole, non-negative count from a header, or null for anything else, an empty header included */
function readCount(response: Response, header: string): number | null {
  const value = response.headers.get(header)
  if (value === null || !/^\d+$/.test(value)) return null
  const count = Number(value)
  return Number.isSafeInteger(count) ? count : null
}

/**
 * Refuses a part that does not carry the place the export expects of it, or that neither points to a next
 * part nor says it is the last
 *
 * A proxy that strips a response header would otherwise end the export early, and one that strips the
 * request header would hand back the first part over and over. Either is stopped here, so no file is saved
 * unless the browser has seen every part in order and the mark of the last one
 */
function requireExpectedPart(response: Response, expectedIndex: number, nextToken: string | null) {
  const index = response.headers.get(EXPORT_PART_INDEX_HEADER)
  const isLast = response.headers.get(EXPORT_LAST_PART_HEADER) === 'true'
  if (index !== String(expectedIndex) || isLast === (nextToken !== null)) {
    throw new Error('The export did not arrive as a whole, so nothing was saved')
  }
}

/**
 * Fetches an export that the server answers in parts, and joins the parts into one file
 *
 * Each part is its own request that keeps the export timeout, and carries the token the part before it
 * answered with. A part the server refuses stops the export with its error, so no file is made from
 * the parts before it. Nothing is returned until the last part has arrived and said it is the last.
 * After each part, the caller is told how many rows have arrived out of the export's total
 *
 * @param path - The export's path, with its filters
 * @param request - The method, headers, body and signal every part is sent with, and who to tell of its progress
 * @returns The parts joined in order, as the type the first part had
 */
export async function fetchExportInParts(path: string, request: ExportPartsRequest = {}): Promise<Blob> {
  const { method = 'GET', headers, body, laterBody = body, signal, onProgress } = request
  const parts: Blob[] = []
  let token: string | null = null
  do {
    try {
      signal?.throwIfAborted()
      const response: Response = await authenticatedRequest(path, {
        method,
        body: token === null ? body : laterBody,
        signal,
        timeoutMs: EXPORT_TIMEOUT_MS,
        headers: { ...headers, ...(token === null ? {} : { [EXPORT_PART_HEADER]: token }) },
      })
      token = response.headers.get(EXPORT_NEXT_PART_HEADER)
      requireExpectedPart(response, parts.length, token)
      parts.push(await response.blob())
      const progress = readProgress(response)
      if (progress) onProgress?.(progress)
    } catch (error) {
      if (parts.length > 0 && typeof error === 'object' && error !== null) failuresAfterFirstPart.add(error)
      throw error
    }
  } while (token !== null)
  return new Blob(parts, { type: parts[0].type })
}

/**
 * Says whether an error came from a part after the first one
 *
 * Only the first part can be refused for a password or another factor, since later parts carry the
 * token instead, so an identity-check dialogue treats a later failure as the export's own
 */
export function failedAfterFirstPart(error: unknown): boolean {
  return typeof error === 'object' && error !== null && failuresAfterFirstPart.has(error)
}
