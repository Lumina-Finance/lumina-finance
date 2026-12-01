import type { User } from '@/api/auth'
import recordingUrl from './recording.json?url'

// Any address does, since a recorded key holds only a path and query, and URL needs a base to read them
const KEY_BASE_URL = 'http://recording.invalid'

/** One answer the server gave while the recording was made */
export type RecordedResponse = {
  status: number
  body: unknown
}

/**
 * The server's answers the demo is drawn from, recorded from the demo account by `make demo-app-data`
 */
export type DemoRecording = {
  /** The moment the demo's clock starts from, as an ISO instant on the day the data ends */
  instant: string
  /** The signed-in user, as signing in returned it */
  user: User
  /** Each answer, keyed by method, then the path under the API's base with its query */
  responses: Record<string, RecordedResponse>
}

/**
 * Loads the recording the demo build ships beside the app
 *
 * @throws Error when the file is missing or isn't a recording, since the demo can't run without one
 */
export async function loadRecording(): Promise<DemoRecording> {
  const response = await fetch(recordingUrl)
  if (!response.ok) throw new Error(`The demo's recording couldn't be loaded (${response.status})`)
  const recording = (await response.json()) as Partial<DemoRecording>
  if (typeof recording.instant !== 'string' || !recording.user || !recording.responses) {
    throw new Error("The demo's recording is missing its instant, user or responses")
  }
  return recording as DemoRecording
}

/**
 * The key a request is looked up by: its method, its path, and its query with the parameters in a
 * fixed order, so two requests asking for the same thing match however each ordered its parameters
 */
export function buildRecordingKey(method: string, path: string, query: URLSearchParams): string {
  const params = [...query.entries()].sort(([a, aValue], [b, bValue]) =>
    a === b ? aValue.localeCompare(bValue) : a.localeCompare(b),
  )
  const search = new URLSearchParams(params).toString()
  return `${method.toUpperCase()} ${path}${search ? `?${search}` : ''}`
}

// Lists whose items the server also answers one at a time at their own address in the same shape,
// which is what opening a transaction asks for, and its merchant
const ITEM_LIST_PATHS = new Set(['/transactions', '/merchants'])

/**
 * Indexes the recorded answers by the key a request is looked up by. The recording keeps each request
 * as the app sent it, as `METHOD path?query`
 *
 * Each transaction or merchant a recorded list holds can also be read on its own, answered with its
 * item from the list, so the recording needn't hold each one twice
 */
export function indexRecording(recording: DemoRecording): Map<string, RecordedResponse> {
  const index = new Map<string, RecordedResponse>()
  const items = new Map<string, RecordedResponse>()
  for (const [recordedKey, response] of Object.entries(recording.responses)) {
    const [method, target] = recordedKey.split(' ', 2)
    const url = new URL(target, KEY_BASE_URL)
    index.set(buildRecordingKey(method, url.pathname, url.searchParams), response)

    if (method !== 'GET' || !ITEM_LIST_PATHS.has(url.pathname) || !Array.isArray(response.body)) continue
    for (const item of response.body as { id: string }[]) {
      items.set(buildRecordingKey('GET', `${url.pathname}/${item.id}`, new URLSearchParams()), {
        status: 200,
        body: item,
      })
    }
  }
  for (const [key, response] of items) if (!index.has(key)) index.set(key, response)
  return index
}
