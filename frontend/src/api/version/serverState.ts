import { useSyncExternalStore } from 'react'
import { CURRENT_APP_VERSION } from '@/api/version/build'
import { admitPageLoad, clearMaintenanceLoads, recordMaintenanceSeen } from '@/api/version/maintenanceLoads'

/** What the page tells the user about the server: it is in maintenance, or it runs another version */
export type ServerNotice = 'maintenance' | 'update'

type ServerState = {
  isMaintenance: boolean

  // The release the server last reported in this page load, never one saved by an earlier load,
  // since a reload would otherwise show the prompt again until the first check answered
  serverVersion: string | null
}

let state: ServerState = { isMaintenance: false, serverVersion: null }
let appAnswerCount = 0
const listeners = new Set<() => void>()

function setState(next: ServerState) {
  if (next.isMaintenance === state.isMaintenance && next.serverVersion === state.serverVersion) return
  state = next
  listeners.forEach((listener) => listener())
}

/**
 * Starts this page load's picture of the server from nothing, and counts the load against the
 * browser's limit. A load past the limit starts in maintenance, so the screen shows with no request
 * sent, until the limit's minute has passed. Any other load finds out from its own requests
 */
export function beginPageLoad() {
  appAnswerCount = 0
  setState({ isMaintenance: !admitPageLoad(), serverVersion: null })
}

/** Records the release the server reports, as the change check answers */
export function reportServerVersion(serverVersion: string) {
  setState({ ...state, serverVersion })
}

/**
 * Records that the server is in maintenance, for the rest of this page load. No answer ends it, so
 * the screen stays until the person loads the page again and that load asks the server
 */
export function reportMaintenance() {
  if (state.isMaintenance) return
  recordMaintenanceSeen()
  setState({ ...state, isMaintenance: true })
}

/**
 * Records an answer the app itself made, a refusal or a server error as much as a success, since the
 * app is running to make it. Before any maintenance was recorded in this page load, it also forgets
 * the browser's count of loads made during one, since the maintenance is over
 */
export function reportAppAnswered() {
  appAnswerCount += 1
  if (!state.isMaintenance) clearMaintenanceLoads()
}

/**
 * How many answers the app has made in this page load, so a slower source of news, such as the
 * maintenance file, can tell the app answered after it asked
 */
export function getAppAnswerCount() {
  return appAnswerCount
}

/** Whether this page load has recorded a maintenance */
export function isMaintenanceReported() {
  return state.isMaintenance
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Reads what to tell the user, maintenance first since a page that can't reach a working server has
 * no use for an update. A page built without a release number, as a development build is, or a server
 * that reports none can't be told to be behind, so only two reported releases that differ count as
 * an update
 */
export function getServerNotice(pageVersion: string = CURRENT_APP_VERSION): ServerNotice | null {
  if (state.isMaintenance) return 'maintenance'
  if (state.serverVersion && pageVersion && state.serverVersion !== pageVersion) return 'update'
  return null
}

/** What this page should tell the user about the server now, or null while there is nothing to say */
export function useServerNotice() {
  // The same read serves a render with no browser around it, as the screens' tests make
  const read = () => getServerNotice()
  return useSyncExternalStore(subscribe, read, read)
}
