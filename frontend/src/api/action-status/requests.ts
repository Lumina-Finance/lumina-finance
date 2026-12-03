import type { ActionName, ActionStatuses } from '@/api/action-status/types'
import { authenticatedFetch } from '@/api/client'
import { buildQueryString } from '@/api/utils/queryString'

/**
 * Asks whether each action is open to the signed-in user. The question changes nothing on the server
 * and counts against no limit
 */
export function fetchActionStatuses(actions: ActionName[], signal?: AbortSignal) {
  return authenticatedFetch<ActionStatuses>(`/me/action-status${buildQueryString({ action: actions })}`, { signal })
}
