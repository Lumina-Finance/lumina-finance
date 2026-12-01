import { authenticatedRequest } from '@/api/client'
import { EXPORT_TIMEOUT_MS } from '@/api/shared/exportTimeout'

/** Carries back the token a part answered with, so the server knows which part to make next */
const EXPORT_PART_HEADER = 'Export-Part'

/** Holds the token for the part after the one just answered, and is absent from the last part */
const EXPORT_NEXT_PART_HEADER = 'Export-Next-Part'

/** Holds the part's place in the export, 0 for the first, on every part */
const EXPORT_PART_INDEX_HEADER = 'Export-Part-Index'

/** Marks the last part. That part has no next token */
const EXPORT_LAST_PART_HEADER = 'Export-Last-Part'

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
 * the parts before it. Nothing is returned until the last part has arrived and said it is the last
 *
 * @param path - The export's path, with its filters
 * @param request - The method, headers, body and signal every part is sent with
 * @returns The parts joined in order, as the type the first part had
 */
export async function fetchExportInParts(path: string, request: ExportPartsRequest = {}): Promise<Blob> {
  const { method = 'GET', headers, body, laterBody = body, signal } = request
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
