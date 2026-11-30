import { useEffect, useReducer } from 'react'
import { useActionClosedReason } from '@/api/action-status'
import { useSyncBankAccount, type BankConnection, type BankLink, type BankProvidersResponse } from '@/api/bank-sync'
import { useActionFeedback } from '@/hooks/useActionFeedback'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import { useRelativeTimeRefresh } from '@/hooks/useRelativeTimeRefresh'
import { useToast } from '@/hooks/useToast'
import {
  describeSyncNow,
  describeSyncNowBlock,
  SYNC_FAILED_MESSAGE,
} from '@/pages/accounts/detail/components/bank-link/syncNow'
import { getSaveFailureMessage } from '@/utils/createFailure'
import { callWhenPassed } from '@/utils/timing'

/**
 * Sync now for a live link, shared by every control that offers it: what it shows, why it is held
 * back, and the press. A spent request budget lets it go once a request frees up, whether or not the
 * connection has been read again since, and its reason is worded again each minute until then, so when
 * more requests are available stays current. A press the server refuses says why in a toast. An
 * account whose currency keeps it read-only holds the sync back with that reason, and so does a user
 * who may only read their data
 *
 * A limit on bank sync follows those with the server's own sentence, asked when the control shows,
 * ahead of the link's own reasons
 */
export function useSyncNow(
  link: BankLink,
  connection: BankConnection | undefined,
  providers: BankProvidersResponse | undefined,
  readOnlyReason: string | null = null,
) {
  const sync = useSyncBankAccount()
  const feedback = useActionFeedback()
  const { showToast } = useToast()
  const personReason = useReadOnlyReason()

  const [, renderAgain] = useReducer((count: number) => count + 1, 0)
  const budgetFreesAt = connection?.request_budget.available_again_at ?? null
  useEffect(() => callWhenPassed(budgetFreesAt, renderAgain), [budgetFreesAt])
  useRelativeTimeRefresh(() => describeSyncNowBlock(link, connection, providers) ?? '')

  const closedReason = useActionClosedReason('sync_now')
  const { status, block: linkBlock } = describeSyncNow(feedback.status, link, connection, providers)
  // A sync under way keeps its own spinner, so a pause that comes in meanwhile waits for it to end
  const block = status === 'idle' ? (closedReason ?? linkBlock) : linkBlock
  const syncNow = () => {
    void feedback
      .run(() => sync.mutateAsync(link.account_id))
      .catch((cause: unknown) => {
        showToast({ status: 'error', text: getSaveFailureMessage(cause, SYNC_FAILED_MESSAGE) })
      })
  }

  // A read-only account takes nothing from its bank, so its reason holds the sync back before any other,
  // and the person's own comes before that, since it holds back every account
  return { status, block: personReason ?? readOnlyReason ?? block, busy: status !== 'idle', syncNow }
}
