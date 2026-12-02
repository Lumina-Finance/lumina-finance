import { readStoredValue, removeStoredValue, writeStoredValue } from '@/utils/browserStorage'

// The page loads this browser has made since it last saw the maintenance screen, as times in
// milliseconds. The value exists only while the browser last saw the screen, so a working app's loads
// are never counted. It holds no user's data, so it needs no user id
const MAINTENANCE_LOADS_KEY = 'lumina:maintenance_loads'

// How many loads a browser may spend asking the server in one window. A person refreshing by hand
// stays well under it, and a held key or a script doesn't
export const MAINTENANCE_LOAD_LIMIT = 10
export const MAINTENANCE_LOAD_WINDOW_MS = 60_000

// Whether the browser holds a saved record, so an answer from the server removes the record only when
// there is one to remove
let hasRecord = false

function readRecentLoads(now: number): number[] | null {
  const stored = readStoredValue(MAINTENANCE_LOADS_KEY)
  if (stored === null) return null
  try {
    const loads: unknown = JSON.parse(stored)
    if (!Array.isArray(loads)) return []
    return loads.filter(
      (time): time is number => typeof time === 'number' && time <= now && now - time < MAINTENANCE_LOAD_WINDOW_MS,
    )
  } catch {
    return []
  }
}

function saveLoads(loads: number[]) {
  hasRecord = writeStoredValue(MAINTENANCE_LOADS_KEY, JSON.stringify(loads))
}

/**
 * Counts this page load against the browser's limit and says whether it may ask the server
 *
 * Only a browser that last saw the maintenance screen is limited. A load past the limit is not
 * counted, so the hold ends a minute after the oldest counted load rather than moving with each
 * refresh the person makes meanwhile. Where the browser refuses storage, every load asks
 *
 * @param now - The time of this load, in milliseconds
 */
export function admitPageLoad(now: number = Date.now()): boolean {
  const loads = readRecentLoads(now)
  hasRecord = loads !== null
  if (loads === null) return true
  if (loads.length >= MAINTENANCE_LOAD_LIMIT) return false
  saveLoads([...loads, now])
  return true
}

/**
 * Records that this browser saw the maintenance screen, with no load counted yet, since the load
 * that saw it was made before the browser had seen the screen. An earlier record of the same
 * maintenance is left as it is
 */
export function recordMaintenanceSeen() {
  if (hasRecord) return
  saveLoads([])
}

/** Forgets the count, since the server answered and the next maintenance starts a new one */
export function clearMaintenanceLoads() {
  if (!hasRecord) return
  hasRecord = false
  removeStoredValue(MAINTENANCE_LOADS_KEY)
}
