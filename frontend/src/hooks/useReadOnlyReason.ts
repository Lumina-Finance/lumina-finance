import { useReadOnlyNotice } from '@/api/user'

/** What a control that would change the user's data says while the user may only read it */
export const READ_ONLY_REASON = 'Your data is read-only'

/**
 * Says why a control that would change the user's data can't be used, or null while it can
 *
 * Every such control reads this, named before any reason of its own, so the whole app holds back
 * together while the server says the user may only read their data
 */
export function useReadOnlyReason(): string | null {
  return useReadOnlyNotice() ? READ_ONLY_REASON : null
}
