import { isMaintenanceFailure, useServerNotice } from '@/api/version'

/**
 * Whether a screen's or a card's failure belongs to a server in maintenance, read again when a
 * maintenance starts, since only loading the page again ends one
 */
export function useMaintenanceFailure(error: unknown) {
  return isMaintenanceFailure(error, useServerNotice())
}
