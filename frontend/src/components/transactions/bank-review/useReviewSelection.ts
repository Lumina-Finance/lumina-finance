import { useCallback, useMemo, useState } from 'react'
import { useReviewItems, type BankReviewItem } from '@/api/bank-sync'
import type { ReviewRowSelection } from '@/components/transactions/bank-review/ReviewBlock'
import { isRowSelectable } from '@/components/transactions/bulk-edit/selection'
import { useBulkSelection } from '@/components/transactions/bulk-edit/useBulkSelection'
import { useBankItemScope } from '@/components/transactions/hooks/useBankItemScope'
import type { TickedReviewItem } from '@/components/transactions/utils/bankReview'

/**
 * Returns the version each ticked item had when it was ticked, keeping the ones already held. The map
 * comes back unchanged while the ticks do, so a render that changes none sets no state
 *
 * @param held - The versions held so far
 * @param selectedIds - The items ticked now
 * @param items - The ticked items as the list has them
 */
export function keepTickedVersions(
  held: ReadonlyMap<string, number>,
  selectedIds: string[],
  items: BankReviewItem[],
): ReadonlyMap<string, number> {
  const current = new Map(items.map((item) => [item.id, item.version]))
  const next = new Map<string, number>()
  for (const id of selectedIds) {
    const version = held.get(id) ?? current.get(id)
    if (version !== undefined) next.set(id, version)
  }
  const isSame = next.size === held.size && [...next.keys()].every((id) => held.has(id))
  return isSame ? held : next
}

/**
 * Holds which new items waiting for review the user ticked, for Approve selected in the block, and for a
 * bulk edit or a bulk dismissal beside the ledger transactions the list ticks
 *
 * Reads the same pages the review block shows, so a ticked item stays ticked while the block is
 * closed or scrolled past, and leaves the selection once it is decided anywhere. The ticks empty
 * when the block's accounts change, but not on a search, since a search doesn't narrow the block
 *
 * @param listAccountIds - The accounts the list is filtered or fixed to, empty or absent for every account
 * @param limit - How many items may be ticked. That is what the ledger ticks leave of one bulk edit
 */
export function useReviewSelection(listAccountIds: string[] | undefined, limit: number) {
  const { accountIds, isInScope, accountById } = useBankItemScope(listAccountIds)
  const { data: pages, isFetching } = useReviewItems(accountIds, isInScope)

  const newItems = useMemo<BankReviewItem[]>(
    () =>
      isInScope
        ? (pages?.pages ?? [])
            .flatMap((page) => page.items)
            .filter((item) => item.kind === 'new' && accountById.has(item.account_id))
        : [],
    [pages, isInScope, accountById],
  )
  // An item in an account the server keeps read-only can't be added, so a bulk edit can't take it
  const readOnlyReasons = useMemo(() => {
    const reasons = new Map<string, string>()
    for (const item of newItems) {
      const reason = accountById.get(item.account_id)?.read_only_reason
      if (reason) reasons.set(item.id, reason)
    }
    return reasons
  }, [newItems, accountById])
  const readOnlyReasonFor = useCallback((itemId: string) => readOnlyReasons.get(itemId), [readOnlyReasons])
  const rows = useMemo(
    () => newItems.map((item) => ({ id: item.id, isReadOnly: readOnlyReasons.has(item.id) })),
    [newItems, readOnlyReasons],
  )
  const requestKey = JSON.stringify(accountIds ?? 'all')
  const selection = useBulkSelection(rows, requestKey, !isFetching, limit)

  const selectedIdsSet = useMemo(() => new Set(selection.selectedIds), [selection.selectedIds])
  const selectedItems = useMemo(
    () => newItems.filter((item) => selectedIdsSet.has(item.id)),
    [newItems, selectedIdsSet],
  )

  // The version each item had when it was ticked. A sync may change a ticked item under the user, and
  // approving it adds the values it holds, so the press sends this version and the server leaves a changed one
  const [tickedVersions, setTickedVersions] = useState<ReadonlyMap<string, number>>(new Map())
  const nextVersions = keepTickedVersions(tickedVersions, selection.selectedIds, selectedItems)
  if (nextVersions !== tickedVersions) setTickedVersions(nextVersions)
  const tickedItems = useMemo<TickedReviewItem[]>(
    () =>
      selectedItems.map((item) => {
        const version = nextVersions.get(item.id) ?? item.version
        return {
          ...item,
          version,
          hasChanged: version !== item.version,
          isArchived: accountById.get(item.account_id)?.is_archived ?? false,
        }
      }),
    [selectedItems, nextVersions, accountById],
  )

  const { markFor, toggle, handlePointerEnter, handlePointerLeaveList } = selection
  const isSelectable = useCallback(
    (itemId: string) => isRowSelectable(itemId, selectedIdsSet, readOnlyReasonFor(itemId) !== undefined, limit),
    [selectedIdsSet, limit, readOnlyReasonFor],
  )
  const rowSelection = useMemo<ReviewRowSelection>(
    () => ({
      markFor,
      isSelectable,
      readOnlyReasonFor,
      onToggle: toggle,
      onPointerEnter: handlePointerEnter,
      onPointerLeaveList: handlePointerLeaveList,
    }),
    [markFor, isSelectable, readOnlyReasonFor, toggle, handlePointerEnter, handlePointerLeaveList],
  )

  // The first page counts every new item in scope, loaded or not
  const newItemCount = isInScope ? (pages?.pages[0]?.counts.new ?? 0) : 0

  return {
    // The accounts the review block reads its items for. A bulk decision lowers their counts
    scope: accountIds,
    selectedItems,

    // The same items, each at the version it had when it was ticked
    tickedItems,
    rowSelection,
    newItemCount,
    untick: selection.untick,
    clear: selection.clear,
  }
}
