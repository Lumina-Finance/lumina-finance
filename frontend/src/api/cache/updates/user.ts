import type { QueryClient } from '@tanstack/react-query'
import { invalidateAggregateData, invalidateImportRules } from '@/api/cache/invalidation'
import { userKeys } from '@/api/cache/queryKeys'
import type { RunwayResult, RunwaySettings, UpdateProfilePayload } from '@/api/user/types'

/**
 * Invalidates aggregate data when a profile change alters it: the timezone decides which day each
 * amount falls on, and the base currency is what every total is converted into. Whether import rules set
 * categories in either direction changes what they give, so it refreshes what a change to a rule does
 */
export function invalidateProfileUpdateCaches(queryClient: QueryClient, payload: UpdateProfilePayload) {
  if ('tz' in payload || 'base_currency' in payload) invalidateAggregateData(queryClient)
  if ('import_rules_either_direction' in payload) invalidateImportRules(queryClient)
}

/**
 * Updates runway account caches after the selected account list changes
 */
export function updateRunwayAccountCaches(queryClient: QueryClient, accountIds: string[]) {
  queryClient.setQueryData(userKeys.runwayAccounts(), accountIds)
  queryClient.setQueryData<RunwaySettings | undefined>(userKeys.runwaySettings(), (current) =>
    current ? { ...current, accountIds } : current,
  )
  queryClient.invalidateQueries({ queryKey: userKeys.runway(), exact: true })
}

/**
 * Updates runway settings caches after thresholds or selected accounts change
 */
export function updateRunwaySettingsCaches(queryClient: QueryClient, settings: RunwaySettings) {
  queryClient.setQueryData(userKeys.runwaySettings(), settings)
  queryClient.setQueryData(userKeys.runwayAccounts(), settings.accountIds)
  queryClient.setQueryData<RunwayResult | undefined>(userKeys.runway(), (current) =>
    current ? { ...current, thresholds: settings.thresholds } : current,
  )
  queryClient.invalidateQueries({ queryKey: userKeys.runway(), exact: true })
}
