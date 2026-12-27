import { formatList } from '@/utils/formatList'

export const REFRESH_ALREADY_ROTATED_STATUS = 409
export const REFRESH_ALREADY_ROTATED_DETAIL = 'Refresh token was already rotated'

// What a proxy in front of the app answers with its own page when the app is slow or out of reach.
// The app sends these too, such as a 502 for a provider it couldn't reach, but always with a detail
export const GATEWAY_STATUSES = new Set([502, 503, 504])

// The one status a maintenance answer comes with
export const MAINTENANCE_STATUS = 503

// What every screen shows while the server is in maintenance. The page words it rather than the
// response, so the notice and the cards that failed to load say the same thing
export const MAINTENANCE_MESSAGE =
  'Lumina Finance is currently undergoing maintenance. We will be back online very soon.'

interface ApiErrorOptions {
  attemptsRemaining?: number
  detail?: string
  fieldErrors?: ApiFieldError[]
  isMaintenance?: boolean
  refusedFields?: string[]
  exportTooLarge?: ExportTooLarge
}

/** What an export refused for its size says beside the sentence: the latest end date that would fit from the chosen start, as "YYYY-MM-DD", or null when none does */
export type ExportTooLarge = {
  latestEnd: string | null
}

export class ApiError extends Error {
  status: number

  /** Step-up attempts left before the session's step-up count locks and signs the user out, when the response reports it */
  attemptsRemaining?: number

  // Set only where the response body carried a `detail`, so an empty one is the app's own way of
  // knowing the backend offered no explanation. `message` cannot answer that: it falls back to the
  // friendly sentence the client shows when the server said nothing
  /** The backend's own explanation of the failure, where the response carried one */
  detail?: string

  /** The request fields the server's validation refused, where the refusal listed them */
  fieldErrors?: ApiFieldError[]

  /** The form fields a refusal is about, by key, where the server named some rather than all */
  refusedFields?: string[]

  /** Whether the server answered that it is in maintenance, so the request was not carried out */
  isMaintenance: boolean

  /** Set where the server refused an export for being over its size ceiling, so the page can write the advice in the user's own date format */
  exportTooLarge?: ExportTooLarge

  constructor(message: string, status: number, options: ApiErrorOptions = {}) {
    super(message)
    // Without this the class inherits the plain Error name, so a copied bug report cannot tell a
    // request the server refused from a render that threw
    this.name = 'ApiError'
    this.status = status
    this.attemptsRemaining = options.attemptsRemaining
    this.detail = options.detail
    this.fieldErrors = options.fieldErrors
    this.refusedFields = options.refusedFields
    this.exportTooLarge = options.exportTooLarge
    this.isMaintenance = options.isMaintenance ?? false
  }
}

/**
 * Whether a failed request carries the app's own answer. One that doesn't may still have been
 * carried out: the browser never got an answer, or a proxy gave up waiting on the app and answered
 * with its own page while the app went on
 */
export function isAnsweredByApp(error: unknown): error is ApiError {
  return error instanceof ApiError && !(GATEWAY_STATUSES.has(error.status) && error.detail === undefined)
}

/**
 * Returns the sentence the app refused a sign-in or a session renewal with, to show as it is, or null
 * for any other failure. A proxy's 403 page carries no sentence, so it is never taken for a refusal
 */
export function readRefusalSentence(error: unknown): string | null {
  return error instanceof ApiError && error.status === 403 && error.detail ? error.detail : null
}

/**
 * Returns whether an auth error represents a stale refresh rotation response
 */
export function isRefreshAlreadyRotatedError(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    error.status === REFRESH_ALREADY_ROTATED_STATUS &&
    error.message === REFRESH_ALREADY_ROTATED_DETAIL
  )
}

/** Why restoring a session on page load failed */
export type SessionRestoreFailure = 'rejected' | 'rotated' | 'unavailable'

/**
 * Reads a failed session restore as the server refusing the session, a refresh that lost a rotation
 * race, or a failure that says nothing about the session, such as a gateway error or a dropped request
 *
 * The refresh route refuses a session only with 401, which also clears its cookie, so nothing else
 * may sign the user out
 */
export function getSessionRestoreFailure(error: unknown): SessionRestoreFailure {
  if (error instanceof ApiError && error.status === 401) return 'rejected'
  if (isRefreshAlreadyRotatedError(error)) return 'rotated'
  return 'unavailable'
}

// What a failed request shows when the server sent no explanation of its own, such as a 500 with an
// empty body or a gateway's page. The status stays on the error for the copied report
export const NO_EXPLANATION_MESSAGE = 'Oops, something went wrong. Please try again.'

// Where a field error's location starts with the part of the request it was found in rather than
// the field's own name
const REQUEST_PARTS = new Set(['body', 'query', 'path', 'header', 'cookie'])

/** A request field the server's validation refused, and why */
export interface ApiFieldError {
  /** The field's own name, the last name in its location */
  field: string

  /**
   * Where the field sits in the request, without the part of the request it was found in. Keeps the
   * list indices that `field` leaves out, so an error at `["conditions", 2, "condition", "amount",
   * "value"]` can be told from one on another row
   */
  path: Array<string | number>
  message: string
}

/**
 * Reads the field errors from a validation refusal, whose `detail` is a list of
 * `{ loc, msg }` entries rather than a sentence
 */
function readFieldErrors(detail: unknown): ApiFieldError[] | undefined {
  if (!Array.isArray(detail)) return undefined
  const fieldErrors = detail.flatMap((entry): ApiFieldError[] => {
    if (typeof entry !== 'object' || entry === null || typeof entry.msg !== 'string') return []
    const loc: unknown[] = Array.isArray(entry.loc) ? entry.loc : []
    const path = loc.filter(
      (part): part is string | number =>
        typeof part === 'number' || (typeof part === 'string' && !REQUEST_PARTS.has(part)),
    )
    const names = path.filter((part): part is string => typeof part === 'string')
    return [{ field: names.at(-1) ?? '', path, message: entry.msg }]
  })
  return fieldErrors.length > 0 ? fieldErrors : undefined
}

// What a validation refusal shows when none of its entries names a field
const UNNAMED_FIELDS_MESSAGE = "Oops, some of what you entered wasn't accepted. Please check it and try again."

/**
 * Says which fields a validation refusal named, as "the credit limit and name", leaving out the
 * server's reasons, which are written for developers and stay in the copied report
 */
function describeRefusedFields(fieldErrors: ApiFieldError[]): string {
  const names = [...new Set(fieldErrors.map(({ field }) => field.replaceAll('_', ' ').trim()).filter(Boolean))]
  if (names.length === 0) return UNNAMED_FIELDS_MESSAGE
  const list = formatList(names)
  return names.length === 1
    ? `Oops, the ${list} wasn't accepted. Please check it and try again.`
    : `Oops, the ${list} weren't accepted. Please check them and try again.`
}

/**
 * Whether a response is the server saying it is in maintenance: a 503 whose body says
 * `"maintenance": true`. A 503 without that marker is a request that ran or waited too long, or a
 * gateway giving up, and neither says anything of maintenance
 */
export function isMaintenanceAnswer(status: number, body: unknown) {
  return status === MAINTENANCE_STATUS && hasMaintenanceMarker(body)
}

/** Whether a parsed JSON body says `"maintenance": true`, whether a response or a file carries it */
export function hasMaintenanceMarker(body: unknown) {
  return typeof body === 'object' && body !== null && (body as { maintenance?: unknown }).maintenance === true
}

function readDetail(body: unknown): unknown {
  return typeof body === 'object' && body !== null ? (body as { detail?: unknown }).detail : undefined
}

/** Reads the size refusal an export's 422 carries beside its sentence, or undefined for any other body */
function readExportTooLarge(body: unknown): ExportTooLarge | undefined {
  const marker =
    typeof body === 'object' && body !== null ? (body as { export_too_large?: unknown }).export_too_large : undefined
  if (typeof marker !== 'object' || marker === null) return undefined
  const latestEnd = (marker as { latest_end?: unknown }).latest_end
  return { latestEnd: typeof latestEnd === 'string' ? latestEnd : null }
}

/**
 * The sentence a response body's `detail` gives, or undefined when it gives none, as a blank one or a
 * validation refusal's list. The app sends one with every failure it explains, so a gateway status
 * carrying one is the app's own answer
 */
export function readSentenceDetail(body: unknown): string | undefined {
  const detail = readDetail(body)
  return typeof detail === 'string' && detail.trim() ? detail : undefined
}

/**
 * Builds the error a failed response stands for from its status and its parsed body, if any
 *
 * A maintenance answer gets the page's own maintenance sentence. Otherwise, a sentence the server
 * sent is the message. A validation refusal names the fields it refused and keeps the server's
 * reasons as `fieldErrors`. Anything else, including no body at all, gets the friendly sentence,
 * since a status code is not something a user can act on
 */
export function buildApiError(
  status: number,
  body: unknown,
  options: Omit<ApiErrorOptions, 'detail' | 'fieldErrors' | 'isMaintenance'> = {},
): ApiError {
  if (isMaintenanceAnswer(status, body)) {
    return new ApiError(MAINTENANCE_MESSAGE, status, { ...options, detail: MAINTENANCE_MESSAGE, isMaintenance: true })
  }

  const sentence = readSentenceDetail(body)
  if (sentence !== undefined) {
    return new ApiError(sentence, status, { ...options, detail: sentence, exportTooLarge: readExportTooLarge(body) })
  }

  const fieldErrors = readFieldErrors(readDetail(body))
  if (fieldErrors) {
    return new ApiError(describeRefusedFields(fieldErrors), status, { ...options, fieldErrors })
  }

  return new ApiError(NO_EXPLANATION_MESSAGE, status, options)
}
