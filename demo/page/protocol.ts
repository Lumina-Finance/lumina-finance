// The messages the page and the demo's server worker pass each other

/** The steps the server's start goes through, in order, as the loading screen names them */
export const START_STEPS = ['database', 'python', 'libraries', 'server'] as const
export type StartStep = (typeof START_STEPS)[number]

/** What the page sends the worker */
export type ToWorker =
  | {
      type: 'start'
      /** Where the build's runtime folder is served, ending in a slash */
      runtimeUrl: string
      /** The page's own address. The server treats it as its own */
      origin: string
      /** The demo clock's offset from the real one, the same as the page's */
      clockOffsetMs: number
    }
  | {
      type: 'request'
      id: number
      method: string
      /** The path under the API, with its query */
      path: string
      headers: Record<string, string>
      body: Uint8Array | null
    }

/** What the worker sends the page */
export type FromWorker =
  | { type: 'step'; step: StartStep }
  | { type: 'ready' }
  | { type: 'failed'; message: string }
  | { type: 'response'; id: number; status: number; headers: [string, string][]; body: Uint8Array<ArrayBuffer> }
  | { type: 'email'; recipient: string; subject: string; text: string }

/** What the build writes beside the runtime's files */
export type RuntimeManifest = {
  /** The demo's today, as YYYY-MM-DD */
  day: string
  /** The packages of Pyodide's own the server loads */
  pyodidePackages: string[]
  /** Each archive's size in bytes */
  files: Record<string, number>
}
