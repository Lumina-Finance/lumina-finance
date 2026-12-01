import type { QueryClient } from '@tanstack/react-query'
import { actionStatusKeys } from '@/api/cache/queryKeys'
import { invalidateTargets, type InvalidationTarget } from '@/api/cache/invalidation/types'

export const actionStatusTargets: InvalidationTarget[] = [{ queryKey: actionStatusKeys.all }]

/**
 * Asks again whether each action on screen is open, after something the user did that could close
 * or open one, such as adding a transaction or a request the server refused
 */
export function invalidateActionStatuses(queryClient: QueryClient) {
  invalidateTargets(queryClient, actionStatusTargets)
}
