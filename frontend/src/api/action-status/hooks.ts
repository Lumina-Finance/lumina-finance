import { queryOptions, useQuery } from '@tanstack/react-query'
import { fetchActionStatuses } from '@/api/action-status/requests'
import type { ActionName } from '@/api/action-status/types'
import { actionStatusKeys } from '@/api/cache/queryKeys'
import { useAuth } from '@/hooks/useAuth'

// Asked again each time a page holding the action opens, since a limit can open or close between
// visits without any change to the user's data
const ACTION_STATUS_STALE_TIME_MS = 0

/**
 * The read of whether one action is open to the signed-in user
 *
 * @param action - The action asked about
 * @param enabled - Whether to ask at all, false wherever no control for the action is shown
 */
export function actionStatusQueryOptions(action: ActionName, enabled: boolean) {
  return queryOptions({
    queryKey: actionStatusKeys.action(action),
    queryFn: ({ signal }) => fetchActionStatuses([action], signal),
    select: (answer) => answer.actions[action],
    enabled,
    staleTime: ACTION_STATUS_STALE_TIME_MS,
  })
}

/**
 * Says why an action is closed to the signed-in user, in the sentence the server's refusal of it gives
 *
 * An action stays open until the server answers, and where the question fails, since the server still
 * refuses a press that it must. Never shows a limit before it is reached: an open action has no reason
 *
 * @param action - The action the control starts
 * @param enabled - Whether to ask at all, false wherever no control for the action is shown
 * @returns The sentence to show as the control's tooltip, or undefined while the action is open
 */
export function useActionClosedReason(action: ActionName, enabled = true): string | undefined {
  const { accessToken } = useAuth()
  const { data } = useQuery(actionStatusQueryOptions(action, enabled && !!accessToken))
  // A read that is switched off still hands back an answer another page left in the cache, so it is left out here
  return enabled && data && !data.open ? (data.reason ?? undefined) : undefined
}
