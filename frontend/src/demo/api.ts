import { API_BASE } from '@/api/config'
import { buildRecordingKey, indexRecording, type DemoRecording, type RecordedResponse } from './recording'

// The status every refusal answers with. No screen gives it a meaning of its own, unlike 401 (the
// session ended), 404 (the item is gone), 409, 422, 423 and 503 (maintenance), so each screen shows the
// refusal's sentence where it shows any other refused request
export const DEMO_REFUSAL_STATUS = 405

// Shown wherever a save, delete, link or other change shows the server's refusal
export const DEMO_SAVE_REFUSAL = "The demo doesn't save changes."

// Shown in a card's or list's failure state when the recording holds no answer for what it asks
export const DEMO_VIEW_REFUSAL =
  "The demo doesn't include this view. Please choose one of the ranges or filters it opens with."

// What the demo hands the app as its access token. Not shaped like a real one, so the app reads no
// expiry from it and never tries to renew it before a request
const DEMO_ACCESS_TOKEN = 'demo'

// The transactions a refund could be linked to, asked for whenever a transaction opens. Linking is a
// change the demo refuses, so it offers none rather than record a list for every transaction
const REFUND_LINK_CANDIDATES_PATH = /^\/transactions\/[^/]+\/refund-link-candidates$/

const SESSION_RENEWAL_PATH = '/auth/refresh'
const SIGN_OUT_PATH = '/auth/logout'

function answerJson(status: number, body: unknown): Response {
  // A 204 carries no body, and building a Response with one throws
  if (status === 204) return new Response(null, { status })
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

/**
 * Answers one request to the API from the recording, the way the server answered it
 *
 * Renewing the session returns the recorded user. A transaction offers no refund to link, since
 * linking is a change. A read the recording holds gets its recorded answer, and any other read gets
 * the view refusal, logged as a warning so a check walking the screens can count what the recording
 * lacks. Every other change gets the save refusal
 */
export function answerFromRecording(
  recording: DemoRecording,
  answers: Map<string, RecordedResponse>,
  method: string,
  path: string,
  query: URLSearchParams,
): Response {
  const verb = method.toUpperCase()
  if (verb === 'POST' && path === SESSION_RENEWAL_PATH) {
    return answerJson(200, { user: recording.user, access_token: DEMO_ACCESS_TOKEN, token_type: 'bearer' })
  }
  if (verb !== 'GET') return answerJson(DEMO_REFUSAL_STATUS, { detail: DEMO_SAVE_REFUSAL })
  if (REFUND_LINK_CANDIDATES_PATH.test(path)) return answerJson(200, [])

  const key = buildRecordingKey(verb, path, query)
  const recorded = answers.get(key)
  if (recorded) return answerJson(recorded.status, recorded.body)
  console.warn(`The demo has no recorded answer for ${key}`)
  return answerJson(DEMO_REFUSAL_STATUS, { detail: DEMO_VIEW_REFUSAL })
}

/**
 * Signing out opens the demo again from its first screen, since the demo has no sign-in of its own
 * and the page renews the session as it loads
 *
 * The answer never comes. Answering would let the app move to its sign-in page for a moment before
 * the new page replaces it
 */
function restartDemo(): Promise<Response> {
  globalThis.location.replace(import.meta.env.BASE_URL)
  return new Promise<Response>(() => {})
}

/**
 * Answers every request the app sends to its API from the recording, so nothing the app asks for
 * leaves the browser. Requests for the page's own files, such as the emoji list, go out as before
 */
export function installRecordedApi(recording: DemoRecording): void {
  const answers = indexRecording(recording)
  const sendRequest = globalThis.fetch.bind(globalThis)
  const apiRoot = new URL(API_BASE, globalThis.location.origin)
  const apiPath = apiRoot.pathname.replace(/\/$/, '')

  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    const isApiRequest =
      url.origin === apiRoot.origin && (url.pathname === apiPath || url.pathname.startsWith(`${apiPath}/`))
    if (!isApiRequest) return sendRequest(input, init)
    const path = url.pathname.slice(apiPath.length)
    if (request.method.toUpperCase() === 'POST' && path === SIGN_OUT_PATH) return restartDemo()
    return answerFromRecording(recording, answers, request.method, path, url.searchParams)
  }
}
