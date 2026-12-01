import {
  ApiError,
  buildApiError,
  getSessionRestoreFailure,
  isRefreshAlreadyRotatedError,
  readRefusalSentence,
} from '@/api/auth/errors'
import type {
  AuthResponse,
  CompletedPasswordReset,
  ConfirmedEmailChange,
  ConfirmSignupPayload,
  ForgotPasswordPayload,
  LoginPayload,
  LoginResult,
  MfaRequiredResponse,
  MfaVerifyPayload,
  RegistrationStatus,
  ResetLinkStatus,
  ResetPasswordPayload,
  ResetPasswordResult,
  ResetPasswordVerifyPayload,
  SignupPayload,
} from '@/api/auth/types'
import { fetchFromServer } from '@/api/server'
import { noteSignInRefused } from '@/utils/signInRefusedNotice'

const REFRESH_ROTATION_RETRY_DELAY_MS = 100
const REFRESH_ROTATION_RETRY_TIMEOUT_MS = 5_000
const REFRESH_REQUEST_LOCK_MS = 3_000
const REFRESH_REQUEST_LOCK_KEY = 'lumina:refresh_request_lock_until'

// A failed page-load restore that says nothing about the session, such as a gateway error during a
// restart or a dropped request, is tried once more after this long before the app gives up
const SESSION_RESTORE_RETRY_DELAY_MS = 1_000

/**
 * Resolves after the requested delay
 */
function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds)
  })
}

/**
 * Waits briefly so a winning refresh response can apply its Set-Cookie header
 */
function waitForRefreshRotationCookie(): Promise<void> {
  return wait(REFRESH_ROTATION_RETRY_DELAY_MS)
}

/**
 * Returns browser storage when it can be used for reload coordination
 */
function getRefreshRequestStorage(): Storage | null {
  if (typeof window === 'undefined') return null

  try {
    return window.localStorage
  } catch {
    return null
  }
}

/**
 * Returns how long this page should wait for a refresh started by a previous page
 */
function getRefreshRequestLockRemainingMs(storage: Storage): number {
  const lockedUntil = Number(storage.getItem(REFRESH_REQUEST_LOCK_KEY))
  if (!Number.isFinite(lockedUntil)) {
    storage.removeItem(REFRESH_REQUEST_LOCK_KEY)
    return 0
  }

  const remainingMs = lockedUntil - Date.now()
  if (remainingMs <= 0) {
    storage.removeItem(REFRESH_REQUEST_LOCK_KEY)
    return 0
  }

  return remainingMs
}

/**
 * Waits for an in-flight refresh from a previous page load to finish applying cookies
 */
async function waitForPriorRefreshRequest(): Promise<void> {
  const storage = getRefreshRequestStorage()
  if (!storage) return

  const remainingMs = getRefreshRequestLockRemainingMs(storage)
  if (remainingMs > 0) {
    await wait(remainingMs)
  }
}

/**
 * Stores a short-lived refresh lock that survives page reloads
 */
function setRefreshRequestLock(): string | null {
  const storage = getRefreshRequestStorage()
  if (!storage) return null

  const lockValue = String(Date.now() + REFRESH_REQUEST_LOCK_MS)
  storage.setItem(REFRESH_REQUEST_LOCK_KEY, lockValue)
  return lockValue
}

/**
 * Clears this page's refresh lock without removing a newer page's lock
 */
function clearRefreshRequestLock(lockValue: string | null): void {
  if (!lockValue) return

  const storage = getRefreshRequestStorage()
  if (storage?.getItem(REFRESH_REQUEST_LOCK_KEY) === lockValue) {
    storage.removeItem(REFRESH_REQUEST_LOCK_KEY)
  }
}

/**
 * Sends auth requests with the refresh cookie and normalizes backend error responses
 */
async function requestAuth<T>(path: string, options: RequestInit): Promise<T> {
  const res = await fetchFromServer(path, {
    ...options,

    // Auth endpoints need the httpOnly refresh cookie for session rotation
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...options.headers,
    },
  })

  if (!res.ok) {
    throw buildApiError(res.status, await res.json().catch(() => null))
  }

  // The sign-up and forgot endpoints, and a reset with nothing to report, return 204 with no body,
  // so res.json would throw
  if (res.status === 204) return undefined as T

  return res.json()
}

/**
 * Authenticates a user, resolving to tokens or a second-factor challenge
 */
export function login(payload: LoginPayload): Promise<LoginResult> {
  return requestAuth('/auth/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

/**
 * Narrows a login result to the second-factor challenge case
 */
export function isMfaRequired(result: LoginResult): result is MfaRequiredResponse {
  return 'mfa_required' in result
}

/**
 * Completes a second-factor login by exchanging the challenge token and code for tokens
 */
export function verifyMfa(payload: MfaVerifyPayload): Promise<AuthResponse> {
  return requestAuth('/auth/2fa/verify', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

/**
 * Asks for the confirmation email, always resolving the same way so callers cannot tell whether the
 * address already has an account
 */
export function signup(payload: SignupPayload): Promise<void> {
  return requestAuth('/auth/signup', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

/**
 * Creates the account an emailed link was sent for, with the password chosen on opening it, and starts
 * an authenticated session
 */
export function confirmSignup(payload: ConfirmSignupPayload): Promise<AuthResponse> {
  return requestAuth('/auth/signup/confirm', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

/**
 * Changes an account's email to the address its emailed link was sent to, and ends every session of
 * the account
 *
 * Needs no session, since the link is opened from a mailbox. The token goes in the body, never the
 * address, so it stays out of access logs
 */
export function confirmEmailChange(token: string): Promise<ConfirmedEmailChange> {
  return requestAuth('/auth/email/change/confirm', {
    method: 'POST',
    body: JSON.stringify({ token }),
  })
}

/**
 * Reads whether the instance accepts new accounts, before anyone is signed in
 */
export function fetchRegistrationStatus(signal?: AbortSignal): Promise<RegistrationStatus> {
  return requestAuth('/auth/registration', { method: 'GET', signal })
}

/**
 * Requests a password reset link, always resolving so callers cannot enumerate accounts
 */
export function forgotPassword(payload: ForgotPasswordPayload): Promise<void> {
  return requestAuth('/auth/password/forgot', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

/**
 * Reads how many linked sign-in providers a reset from this link would remove, spending nothing
 *
 * The token goes in the body, never the address, so it stays out of access logs
 */
export function checkResetLink(token: string, signal?: AbortSignal): Promise<ResetLinkStatus> {
  return requestAuth('/auth/password/reset/check', {
    method: 'POST',
    body: JSON.stringify({ token }),
    signal,
  })
}

/**
 * Sets a new password using the token from the emailed reset link
 *
 * Resolves to a challenge when the account has an active second factor that must verify before
 * the password changes. Otherwise the reset is complete: null, or the notice that it also removed
 * the account's linked sign-in providers
 */
export async function resetPassword(payload: ResetPasswordPayload): Promise<ResetPasswordResult> {
  const result = await requestAuth<ResetPasswordResult | undefined>('/auth/password/reset', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  return result ?? null
}

/**
 * Completes a factor-gated reset with an authenticator or recovery code
 *
 * Resolves to the restricted re-enrolment session after a recovery code. A recovery code wipes every
 * factor and signs out everywhere. After an authenticator code it resolves to null, or to the notice that
 * the reset also removed the account's linked sign-in providers
 */
export async function verifyResetMfa(
  payload: ResetPasswordVerifyPayload,
): Promise<AuthResponse | CompletedPasswordReset> {
  const result = await requestAuth<AuthResponse | CompletedPasswordReset | undefined>('/auth/password/reset/verify', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  return result ?? null
}

/**
 * Refreshes the access token using the httpOnly refresh cookie
 *
 * Retries when the backend reports that another request already rotated the
 * refresh token, because the browser may have a newer cookie from that response
 */
export async function refresh(): Promise<AuthResponse> {
  await waitForPriorRefreshRequest()
  const lockValue = setRefreshRequestLock()
  const startedAt = Date.now()

  try {
    while (true) {
      try {
        return await requestAuth('/auth/refresh', { method: 'POST' })
      } catch (error) {
        // A refused renewal has ended the session on the server, so it reaches every caller as a
        // rejected session. The app then signs out and never refreshes again, and the sentence waits
        // for the sign-in screen
        const refusal = readRefusalSentence(error)
        if (refusal !== null) {
          noteSignInRefused(refusal)
          throw new ApiError('Session expired', 401)
        }
        if (!isRefreshAlreadyRotatedError(error)) throw error
        if (Date.now() - startedAt >= REFRESH_ROTATION_RETRY_TIMEOUT_MS) throw error

        await waitForRefreshRotationCookie()
      }
    }
  } finally {
    clearRefreshRequestLock(lockValue)
  }
}

// Module-scoped so concurrent callers share a single restore. The refresh token is rotated on use, so a
// second parallel refresh would race the first, look up a now-deleted jti, and 401, wiping the
// just-issued cookie on the way out. The retry runs inside the shared restore, after the first attempt
// has settled, so it never runs beside another refresh either
let pendingSessionRestore: Promise<AuthResponse> | null = null

/**
 * Restores the session on page load with the refresh cookie, trying once more when the first refresh
 * fails without the server refusing the session
 *
 * @throws ApiError when the server refuses the session, when the refresh lost a rotation race to
 * another page, or when the second attempt fails too, or the network error that ended the second
 * attempt
 */
export function restoreSession(): Promise<AuthResponse> {
  if (!pendingSessionRestore) {
    pendingSessionRestore = refreshForRestore().finally(() => {
      pendingSessionRestore = null
    })
  }
  return pendingSessionRestore
}

/**
 * Refreshes once, and once more after a failure that says nothing about the session
 */
async function refreshForRestore(): Promise<AuthResponse> {
  try {
    return await refresh()
  } catch (error) {
    if (getSessionRestoreFailure(error) !== 'unavailable') throw error
    await wait(SESSION_RESTORE_RETRY_DELAY_MS)
    return refresh()
  }
}

/**
 * Ends the current session and revokes the active access token
 */
export function logout(accessToken: string): Promise<void> {
  return requestAuth('/auth/logout', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
  })
}
