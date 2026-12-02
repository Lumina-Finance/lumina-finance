import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { invalidateActionStatuses } from '@/api/cache/invalidation'
import {
  invalidateProfileUpdateCaches,
  updateRunwayAccountCaches,
  updateRunwaySettingsCaches,
} from '@/api/cache/updates/user'
import type { StepUpPayload } from '@/api/two-factor/types'
import {
  changePassword,
  fetchDataExport,
  fetchDataExportDays,
  fetchDataExportBeforeDeleting,
  fetchFeatureGrants,
  fetchRunway,
  fetchRunwayAccounts,
  fetchUserProfile,
  fetchRunwaySettings,
  requestEmailChange,
  updateProfile,
  updateRunwayAccounts,
  updateRunwaySettings,
} from '@/api/user/requests'
import type { DataExportRange } from '@/api/user/types'
import { userKeys } from '@/api/cache/queryKeys'
import { runTrackedExport, type ExportTracking } from '@/api/shared/exportParts'
import { getFxAwareStaleTime } from '@/api/shared/fxCache'
import { useAuth } from '@/hooks/useAuth'

const RUNWAY_FX_STALE_TIME_MS = 10 * 60 * 1000

// Asked again each time a page that reads it opens, since the features a user is granted can change
// between visits without any change to their data
const FEATURE_GRANTS_STALE_TIME_MS = 0

/**
 * The read of the features the current user is granted
 *
 * @param enabled - Whether to ask at all
 */
export function featureGrantsQueryOptions(enabled: boolean) {
  return queryOptions({
    queryKey: userKeys.featureGrants(),
    queryFn: ({ signal }) => fetchFeatureGrants(signal),
    enabled,
    staleTime: FEATURE_GRANTS_STALE_TIME_MS,
  })
}

/**
 * Reads the features the current user is granted
 *
 * @param enabled - Whether to ask at all, false wherever no screen would cover a page
 */
export function useFeatureGrants(enabled: boolean) {
  const { accessToken } = useAuth()
  return useQuery(featureGrantsQueryOptions(enabled && !!accessToken))
}

/**
 * The read of the current user's profile, kept apart from the signed-in user so a renewed session
 * leaves it as it is. The change check covers it, so a different currencies token reads it again
 *
 * @param enabled - Whether to ask at all
 */
export function profileQueryOptions(enabled: boolean) {
  return queryOptions({
    queryKey: userKeys.profile(),
    queryFn: ({ signal }) => fetchUserProfile(signal),
    enabled,
  })
}

/**
 * Reads the sentence the server gives when it refuses records in a currency other than the user's
 * main one
 *
 * @returns The sentence, or null while other currencies are allowed or the profile has not loaded,
 * with the query's pending and error state for a caller that tells those apart
 */
export function useForeignCurrenciesRefusal() {
  const { accessToken } = useAuth()
  const { data, isPending, isError } = useQuery(profileQueryOptions(!!accessToken))
  return { refusal: data?.foreign_currencies_refusal ?? null, isPending, isError }
}

/**
 * Reads why the signed-in user may only read their data
 *
 * @returns The server's reason and link, or null while the user may change their data or the
 * profile has not loaded
 */
export function useReadOnlyNotice() {
  const { accessToken } = useAuth()
  const { data } = useQuery(profileQueryOptions(!!accessToken))
  return data?.read_only ?? null
}

/**
 * Updates the current user's editable profile fields
 */
export function useUpdateProfile() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: updateProfile,
    onSuccess: (_, payload) => {
      invalidateProfileUpdateCaches(queryClient, payload)
    },
  })
}

/**
 * Changes the current user's password
 */
export function useChangePassword() {
  return useMutation({
    mutationFn: changePassword,
  })
}

/**
 * Downloads what the current user owns in a date range, leaving every cache alone since the export only reads
 */
export function useDataExport({ minimumPendingMs = 0 }: { minimumPendingMs?: number } = {}) {
  return useMutation({
    mutationFn: ({ range, tracking }: { range: DataExportRange; tracking: ExportTracking }) =>
      runTrackedExport(minimumPendingMs, tracking, () => fetchDataExport(range, tracking.signal, tracking.onProgress)),
  })
}

/** The read of the export's first and last day, asked again whenever the export dialogue opens */
export function dataExportDaysQueryOptions(enabled: boolean) {
  return queryOptions({
    queryKey: userKeys.exportDays(),
    queryFn: ({ signal }) => fetchDataExportDays(signal),
    enabled,
    staleTime: 0,
  })
}

/**
 * Reads the first and last day an export of all time covers for the current user, nothing until an answer has been read
 * successfully since this component mounted. An answer cached from an earlier opening is left out, even when
 * the new read fails and the query keeps the old data, so the dialogue never shows or starts from days the
 * data has moved past
 *
 * @param enabled - Whether to ask at all, true only while the export dialogue is open
 */
export function useDataExportDays(enabled: boolean) {
  const { accessToken } = useAuth()
  const { data, isFetchedAfterMount, isSuccess } = useQuery(dataExportDaysQueryOptions(enabled && !!accessToken))
  return isFetchedAfterMount && isSuccess ? data : undefined
}

/**
 * Downloads what the current user owns in a date range as the copy offered before deleting the profile,
 * after an identity check, leaving every cache alone since the export only reads
 */
export function useDataExportBeforeDeleting({ minimumPendingMs = 0 }: { minimumPendingMs?: number } = {}) {
  return useMutation({
    mutationFn: ({
      range,
      stepUp,
      tracking,
    }: {
      range: DataExportRange
      stepUp?: StepUpPayload
      tracking: ExportTracking
    }) =>
      runTrackedExport(minimumPendingMs, tracking, () =>
        fetchDataExportBeforeDeleting(range, stepUp, tracking.signal, tracking.onProgress),
      ),
  })
}

/**
 * Asks for a confirmation email to a new account address. The address changes only when the emailed
 * link is confirmed, so only whether another request is open is asked again, since this one may have
 * used the last the account is allowed
 */
export function useRequestEmailChange() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: requestEmailChange,
    onSettled: () => invalidateActionStatuses(queryClient),
  })
}

/**
 * Reads account IDs selected for runway calculations
 */
export function useRunwayAccounts() {
  const { accessToken } = useAuth()
  return useQuery({
    queryKey: userKeys.runwayAccounts(),
    queryFn: ({ signal }) => fetchRunwayAccounts(signal),
    enabled: !!accessToken,
    staleTime: 10 * 60 * 1000,
  })
}

/**
 * Updates selected runway accounts and refreshes runway results
 */
export function useUpdateRunwayAccounts() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: updateRunwayAccounts,
    onSuccess: (data) => {
      updateRunwayAccountCaches(queryClient, data)
    },
  })
}

/**
 * Reads runway settings with normalized threshold fields
 */
export function useRunwaySettings() {
  const { accessToken } = useAuth()
  return useQuery({
    queryKey: userKeys.runwaySettings(),
    queryFn: ({ signal }) => fetchRunwaySettings(signal),
    enabled: !!accessToken,
    staleTime: 10 * 60 * 1000,
  })
}

/**
 * Updates runway settings and refreshes dependent runway caches
 */
export function useUpdateRunwaySettings() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: updateRunwaySettings,
    onSuccess: (data) => {
      updateRunwaySettingsCaches(queryClient, data)
    },
  })
}

/**
 * Reads runway results with normalized threshold fields
 */
export function useRunway() {
  const { accessToken } = useAuth()
  return useQuery({
    queryKey: userKeys.runway(),
    queryFn: ({ signal }) => fetchRunway(signal),
    enabled: !!accessToken,
    staleTime: getFxAwareStaleTime(RUNWAY_FX_STALE_TIME_MS),
  })
}
