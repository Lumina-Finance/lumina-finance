import { useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import {
  Check,
  CircleX,
  Download,
  ListChecks,
  LoaderCircle,
  PencilLine,
  SlidersHorizontal,
  Trash2,
  Upload,
} from 'lucide-react'
import { IconLabel } from '@/components/IconLabel'
import { DesktopToolbarControls } from '@/components/list-controls/DesktopToolbarControls'
import { GlassSearchField } from '@/components/list-controls/GlassSearchField'
import { MobileToolbarActions } from '@/components/list-controls/MobileToolbarActions'
import { ToolbarStickyShell } from '@/components/list-controls/ToolbarStickyShell'
import { Crossfade } from '@/components/loading/Crossfade'
import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'
import { getSearchFieldWrapperClassName } from '@/components/list-controls/toolbarStyles'
import { useToolbarShellState } from '@/components/list-controls/useToolbarShellState'
import { TRANSACTION_LIST_EASE } from '@/components/transactions/constants/transactionList'
import type { TransactionListToolbarProps } from '@/components/transactions/toolbar/types'
import { TransactionFilterPanel } from '@/components/transactions/toolbar/FilterPanel'
import { MobileFilterPanel } from '@/components/transactions/toolbar/MobileFilterPanel'
import { useToolbarStickyOffset } from '@/components/transactions/toolbar/hooks/useStickyOffset'
import { EXPORT_LABELS } from '@/components/transactions/utils/exportFile'
import { NOTHING_TICKED_WITH_REVIEW } from '@/components/transactions/bulk-edit/reviewSelection'
import { NOTHING_TICKED } from '@/components/transactions/bulk-edit/selection'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import { joinClassNames } from '@/utils/classNames'
import {
  getAccountOptions,
  getActiveFilterCount,
  getCategoryOptions,
} from '@/components/transactions/utils/filterOptions'

// The phone's selection row, worked out from the room each word needs: every control at 44px with a
// 12px gap, then Edit's word (88px wide with it), Done's (97px) and Filters' (103px), in the order the
// words drop as the row narrows. Each width includes the gap an icon had before it was fitted, so a word
// drops a few pixels before it has to. Dismiss adds one more square control, so with it each word comes in
// 3.5rem later, and below 20.25rem its six squares fit only with the gaps cut to 4px. The classes are
// written out whole, since Tailwind finds them only as they appear in the source
const PHONE_SELECTION_ROW = {
  withoutDismiss: {
    row: 'gap-3',
    filters: '@min-[26.5rem]/bulk-actions:w-auto @min-[26.5rem]/bulk-actions:px-4',
    filtersWord: '@min-[26.5rem]/bulk-actions:inline',
    edit: '@min-[19.5rem]/bulk-actions:px-4',
    editWord: '@min-[19.5rem]/bulk-actions:inline',
    done: '@min-[23rem]/bulk-actions:w-auto @min-[23rem]/bulk-actions:px-4',
    doneWord: '@min-[23rem]/bulk-actions:inline',
  },
  withDismiss: {
    row: 'gap-1 @min-[20.25rem]/bulk-actions:gap-3',
    filters: '@min-[30rem]/bulk-actions:w-auto @min-[30rem]/bulk-actions:px-4',
    filtersWord: '@min-[30rem]/bulk-actions:inline',
    edit: '@min-[23rem]/bulk-actions:px-4',
    editWord: '@min-[23rem]/bulk-actions:inline',
    done: '@min-[26.5rem]/bulk-actions:w-auto @min-[26.5rem]/bulk-actions:px-4',
    doneWord: '@min-[26.5rem]/bulk-actions:inline',
  },
}

/**
 * Orchestrates transaction list search, filters, and responsive toolbar layout
 */
export default function TransactionListToolbar({
  search,
  onSearchChange,
  onSearchSubmit,
  filters,
  setFilter,
  refusedDates,
  categories,
  accounts,
  showAccountFilter,
  checksSummarySpan,
  lockedCurrency,
  onCreateTransaction,
  createLabel = 'Add transaction',
  CreateIcon,
  createDisabled = false,
  createDisabledReason,
  onImport,
  importDisabled = false,
  importDisabledReason,
  onExport,
  exportScope = 'all',
  exportPending = false,
  exportDisabledReason,
  onStickyOffsetChange,
  isSelecting = false,
  selectedCount = 0,
  editDisabledReason,
  onEditSelection,
  deleteDisabledReason,
  onDeleteSelection,
  onDismissSelection,
  dismissDisabledReason,
  onToggleSelecting,
}: TransactionListToolbarProps) {
  const prefersReducedMotion = useReducedMotion()

  // While the user may only read their data, every control that changes it is held back with that reason
  // first. Each takes the reason beside its own, so a list's other reason still shows once the person's is gone
  const readOnlyReason = useReadOnlyReason()
  const isReadOnly = readOnlyReason !== null

  // A list that offers items waiting for review names them too, since either can be ticked
  const nothingTicked = onDismissSelection ? NOTHING_TICKED_WITH_REVIEW : NOTHING_TICKED
  const phoneRow = onDismissSelection ? PHONE_SELECTION_ROW.withDismiss : PHONE_SELECTION_ROW.withoutDismiss

  // Set from the desktop edit button's own onAnimationStart and onAnimationComplete, so the wrap
  // layout hook holds its measurement still for exactly the span its width is changing
  const [isEditActionAnimating, setIsEditActionAnimating] = useState(false)

  // The export button's slot in the desktop row, and its invisible twin as wide as its longest word. The
  // wrap layout counts the slot at the twin's width, so which row Add transaction and the bulk actions
  // sit on is decided from the longest word and never changes with the word on show
  const exportSlotRef = useRef<HTMLSpanElement>(null)
  const exportLongestRef = useRef<HTMLSpanElement>(null)
  const exportReserve = useMemo(() => ({ slotRef: exportSlotRef, longestRef: exportLongestRef }), [])

  // Selection mode swaps the row's own controls, and the wrap layout measures boxes rather than
  // contents, so it is told rather than left to notice. The export word is not part of what it is told,
  // since the layout is worked out at the longest word
  const shell = useToolbarShellState(isSelecting ? 'selecting' : 'browsing', isEditActionAnimating, exportReserve)
  useToolbarStickyOffset(shell.toolbarRef, onStickyOffsetChange)

  // One node for both widths, at the 44px control height the row is built on, which the search field
  // and the collapsed filter pill it stands against both take. Square on a phone and widening for its
  // word on a desktop, but the same height throughout. The accessible name says which import this is,
  // since the word on the button cannot: on a list fixed to one account it files every row into that
  // account, and on the list of every account it is the way to the import page. The reason it is
  // blocked is the button's description, the way the create button's is, so the name still says what
  // the control is
  const importAction = onImport ? (
    <DisabledReasonButton
      className="app-glass-button h-11 w-11 shrink-0 px-0 min-[750px]:w-auto min-[750px]:px-4"
      onClick={onImport}
      disabled={importDisabled || isReadOnly}
      disabledReason={readOnlyReason ?? (importDisabled ? importDisabledReason : undefined)}
      aria-label={showAccountFilter ? 'Import transactions' : 'Import transactions into this account'}
    >
      <IconLabel>
        <Upload size={18} aria-hidden />

        {/* The word is dropped on a phone, where the row is three controls wide and the filters button
            needs the space it would take. The accessible name carries it at both widths */}
        <span className="hidden min-[750px]:inline">Import</span>
      </IconLabel>
    </DisabledReasonButton>
  ) : undefined

  // Sits beside Import in the same 44px glass shape, square on a phone and widening for its word on a
  // desktop. The word says what the file will hold, and the accessible name is that same text so the
  // icon-only phone button says it too. The button is only as wide as its current word needs. When the
  // word changes the old one fades out and then the new one fades in, with the icon staying whole, while the width eases between the two, so
  // Filters and Add transaction slide to their new places rather than jump, and the layout hook is told
  // of the change through the key above. While the file is being prepared it keeps its place and size,
  // with the icon turning, and is held off with `disabled` alone. An empty list holds it off with the reason as its description. Only the
  // export of every transaction opens a confirmation first
  const exportLabel = EXPORT_LABELS[exportScope]
  // Below this width the word is hidden, so a new scope changes nothing anyone sees and must not replay
  // the icon's crossfade. The key then stays put until the word comes back
  const showsExportWord = useMediaQuery('(min-width: 750px)')
  const exportAction = onExport ? (
    <DisabledReasonButton
      className="app-glass-button h-11 w-11 shrink-0 px-0 min-[750px]:w-auto min-[750px]:justify-start min-[750px]:px-4"
      onClick={onExport}
      disabled={exportPending}
      disabledReason={exportPending ? undefined : exportDisabledReason}
      aria-busy={exportPending}
      aria-label={exportLabel}
      aria-haspopup={exportScope === 'all' ? 'dialog' : undefined}
    >
      <Crossfade swapKey={showsExportWord ? exportScope : 'icon'} fitToWidth>
        <IconLabel>
          {exportPending ? (
            <LoaderCircle size={18} className="shrink-0 animate-spin motion-reduce:animate-none" aria-hidden />
          ) : (
            <Download size={18} className="shrink-0" aria-hidden />
          )}
          <span data-crossfade-word className="hidden min-[750px]:inline">
            {exportLabel}
          </span>
        </IconLabel>
      </Crossfade>
    </DisabledReasonButton>
  ) : undefined

  // The desktop row's copy sits in a slot the layout measures, beside a twin of the button at each word
  // stacked in one cell, so the twin is as wide as the longest. The twin is not drawn, takes no room in the
  // row and is hidden from everyone. It carries the button's own classes so the two are measured alike
  const desktopExportAction = exportAction ? (
    <span ref={exportSlotRef} className="relative inline-flex shrink-0">
      {exportAction}
      <span
        ref={exportLongestRef}
        aria-hidden
        className="pointer-events-none invisible absolute left-0 top-0 grid w-max whitespace-nowrap [&>*]:[grid-area:1/1]"
      >
        {Object.values(EXPORT_LABELS).map((word) => (
          <span key={word} className="app-glass-button h-11 px-4">
            <IconLabel>
              <Download size={18} className="shrink-0" />
              <span>{word}</span>
            </IconLabel>
          </span>
        ))}
      </span>
    </span>
  ) : undefined

  // Follows the import button's shape while browsing. In the mobile selection row, Done gains its
  // word once Edit has its own; the named container leaves the desktop layout independent.
  //
  // The icon and the word rise out and the next pair rises in, so pressing it reads as one control
  // changing state. On desktop, Done sits over an unseen copy of Select's longer label, so
  // the button itself never resizes: the desktop toolbar measures its children to decide when the
  // create button stacks, and a width easing under it could flip that decision mid-animation
  const selectAction = onToggleSelecting ? (
    <button
      type="button"
      className={`app-glass-button h-11 w-11 shrink-0 overflow-hidden px-0 ${phoneRow.done} min-[750px]:w-auto min-[750px]:px-4`}
      onClick={onToggleSelecting}
      aria-pressed={isSelecting}
      aria-label={isSelecting ? 'Stop selecting transactions' : 'Select transactions'}
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={isSelecting ? 'done' : 'select'}
          className="grid justify-items-center"
          initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 7 }}
          animate={{ opacity: 1, y: 0 }}
          exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -7 }}
          transition={{ duration: prefersReducedMotion ? 0 : 0.16, ease: TRANSACTION_LIST_EASE }}
        >
          <IconLabel className="[grid-area:1/1]">
            {isSelecting ? <Check size={18} aria-hidden /> : <ListChecks size={18} aria-hidden />}
            <span className={`hidden ${phoneRow.doneWord} min-[750px]:inline`}>{isSelecting ? 'Done' : 'Select'}</span>
          </IconLabel>
          {isSelecting && (
            <span aria-hidden className="invisible hidden [grid-area:1/1] min-[750px]:block">
              <IconLabel>
                <ListChecks size={18} />
                <span>Select</span>
              </IconLabel>
            </span>
          )}
        </motion.span>
      </AnimatePresence>
    </button>
  ) : undefined

  // Edit takes the remaining mobile space, retaining its word longer than Done and Filters.
  function renderEditAction(className: string, labelClassName = 'hidden min-[750px]:inline') {
    if (!onEditSelection) return undefined
    const reason = readOnlyReason ?? editDisabledReason ?? (selectedCount === 0 ? nothingTicked : undefined)
    return (
      <DisabledReasonButton
        className={className}
        onClick={onEditSelection}
        disabledReason={reason}
        aria-label="Edit the selected transactions"
      >
        <IconLabel>
          <PencilLine size={18} className="shrink-0" aria-hidden />
          <span className={labelClassName}>Edit</span>
        </IconLabel>
      </DisabledReasonButton>
    )
  }

  // Sits beside Edit, square below the 1050px breakpoint since the row has no room left for another
  // word. Its reason for being off shows on it when it is pointed at, focused or tapped, as Delete's
  // does in the transaction modal, since a selection holding a bank-imported row is refused for the
  // same reason
  function renderDeleteAction(className: string) {
    if (!onDeleteSelection) return undefined
    const reason = readOnlyReason ?? (selectedCount === 0 ? nothingTicked : deleteDisabledReason)
    return (
      <DisabledReasonButton
        className={className}
        onClick={onDeleteSelection}
        disabledReason={reason}
        aria-label="Delete the selected transactions"
      >
        <IconLabel>
          <Trash2 size={18} aria-hidden />
          <span className="hidden min-[1050px]:inline">Delete</span>
        </IconLabel>
      </DisabledReasonButton>
    )
  }

  // Beside Delete and shaped like it, offered only while new items wait for review
  function renderDismissAction(className: string) {
    if (!onDismissSelection) return undefined
    return (
      <DisabledReasonButton
        className={className}
        onClick={onDismissSelection}
        disabledReason={readOnlyReason ?? dismissDisabledReason}
        aria-label="Dismiss the selected items"
      >
        <IconLabel>
          <CircleX size={18} aria-hidden />
          <span className="hidden min-[1050px]:inline">Dismiss</span>
        </IconLabel>
      </DisabledReasonButton>
    )
  }

  // Animates in beside Done rather than appearing in one frame. The always-present actions keep the
  // row's own gap-3 among themselves in a group of their own; this button's trailing space instead
  // lives inside the animated box, as a margin on the button that the width animation carries along
  // with it, so the space closes with the button instead of sitting at a fixed width until the box
  // unmounts and the row's gap snaps shut behind it
  const desktopEditAction = (
    <AnimatePresence initial={false}>
      {isSelecting && onEditSelection && (
        <motion.div
          key="edit-action"
          data-wrap-above=""
          className="shrink-0 overflow-hidden"
          initial={{ width: 0, opacity: 0 }}
          animate={{ width: 'auto', opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={{ duration: prefersReducedMotion ? 0 : 0.16, ease: TRANSACTION_LIST_EASE }}
          onAnimationStart={() => setIsEditActionAnimating(true)}
          onAnimationComplete={() => setIsEditActionAnimating(false)}
        >
          <div className="flex w-max items-center">
            {renderEditAction('app-glass-button h-11 w-11 shrink-0 px-0 mr-3 min-[750px]:w-auto min-[750px]:px-4')}
            {renderDeleteAction('app-glass-button h-11 w-11 shrink-0 px-0 mr-3 min-[1050px]:w-auto min-[1050px]:px-4')}
            {renderDismissAction('app-glass-button h-11 w-11 shrink-0 px-0 mr-3 min-[1050px]:w-auto min-[1050px]:px-4')}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )

  const accountOptions = useMemo(() => getAccountOptions(accounts), [accounts])
  const categoryOptions = useMemo(() => getCategoryOptions(categories), [categories])
  const activeFilterCount = getActiveFilterCount(filters, showAccountFilter)

  return (
    <>
      <ToolbarStickyShell
        toolbarRef={shell.toolbarRef}
        topRowSentinelRef={shell.topRowSentinelRef}
        toolbarStuckSentinelRef={shell.toolbarStuckSentinelRef}
        desktopInlineLayout={shell.desktopInlineLayout}
        isToolbarStuck={shell.isToolbarStuck}
        isTopRowAtMenuButton={shell.isTopRowAtMenuButton}
      >
        <GlassSearchField
          value={search}
          onValueChange={onSearchChange}
          onSubmit={onSearchSubmit}
          placeholder="Search transactions..."
          wrapperClassName={getSearchFieldWrapperClassName(shell.isTopRowAtMenuButton, shell.desktopInlineLayout)}
        />

        {/* Query this row's available width, including on an account page, from a box around the row,
            since the row's own gap narrows with it. Each threshold reserves room for the
            higher-priority labels and every 44px control before adding a word. Delete, Dismiss and
            Export stay square at every width */}
        {isSelecting ? (
          <div className="@container/bulk-actions w-full min-[750px]:hidden">
            <div className={`flex items-center ${phoneRow.row}`}>
              <button
                type="button"
                className={`app-glass-button relative h-11 w-11 shrink-0 px-0 ${phoneRow.filters}`}
                onClick={shell.openMobileSheet}
                aria-label={activeFilterCount > 0 ? `Filters, ${activeFilterCount} active` : 'Filters'}
              >
                <IconLabel>
                  <SlidersHorizontal size={17} aria-hidden />
                  <span className={`hidden ${phoneRow.filtersWord}`}>Filters</span>
                </IconLabel>
                {activeFilterCount > 0 && (
                  <span
                    aria-hidden
                    className="absolute right-0 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-semibold"
                    style={{ background: 'var(--app-accent-soft)', color: 'var(--app-accent)' }}
                  >
                    {activeFilterCount}
                  </span>
                )}
              </button>
              {renderEditAction(
                `app-glass-button h-11 min-w-11 flex-1 px-0 ${phoneRow.edit}`,
                `hidden ${phoneRow.editWord}`,
              )}
              {renderDeleteAction('app-glass-button h-11 w-11 shrink-0 px-0')}
              {renderDismissAction('app-glass-button h-11 w-11 shrink-0 px-0')}
              {exportAction}
              {selectAction}
            </div>
          </div>
        ) : (
          <MobileToolbarActions
            activeFilterCount={activeFilterCount}
            onOpenFilters={shell.openMobileSheet}
            onPrimaryAction={onCreateTransaction}
            primaryLabel={createLabel}
            PrimaryIcon={CreateIcon}
            primaryDisabled={createDisabled || isReadOnly}
            primaryDisabledReason={readOnlyReason ?? createDisabledReason}
            secondaryAction={
              <>
                {selectAction}
                {importAction}
                {exportAction}
              </>
            }
          />
        )}

        <DesktopToolbarControls
          controlsRef={shell.controlsRef}
          filterGroupRef={shell.filterGroupRef}
          createMeasureRef={shell.createMeasureRef}
          desktopInlineLayout={shell.desktopInlineLayout}
          isTopRowAtMenuButton={shell.isTopRowAtMenuButton}
          desktopCreateStacked={shell.desktopCreateStacked}
          filterPanel={
            // Both go in the filter slot rather than beside the create button, because the layout
            // hook measures this group's own children as they render. A button placed after the
            // group instead would need its own measured twin, or the row would report itself
            // narrower than it draws and stay on one line where it no longer fits. Wrapped as one
            // child, since the group spreads its children apart once the create button stacks. It keeps
            // its full width until then, which the hook measures. Once stacked and wider than the toolbar
            // at the longest export word, as in select mode, it puts its two parts one above the other,
            // Edit and Delete above the rest, rather than running past the edge. That is the hook's
            // decision and not the browser's wrapping, so every word of the button gets the same rows
            <div
              data-natural-row=""
              className={joinClassNames(
                'flex items-center',
                shell.desktopCreateStacked
                  ? joinClassNames(
                      'max-w-full',
                      shell.desktopActionsWrapped ? 'flex-col items-start gap-y-3' : 'flex-nowrap',
                    )
                  : 'shrink-0',
              )}
            >
              {desktopEditAction}
              <div className="flex items-center gap-3">
                {selectAction}
                {importAction}
                {desktopExportAction}
                <TransactionFilterPanel
                  accountOptions={accountOptions}
                  categoryOptions={categoryOptions}
                  filters={filters}
                  setFilter={setFilter}
                  refusedDates={refusedDates}
                  showAccountFilter={showAccountFilter}
                  checksSummarySpan={checksSummarySpan}
                  lockedCurrency={lockedCurrency}
                />
              </div>
            </div>
          }
          createLabel={createLabel}
          CreateIcon={CreateIcon}
          onCreate={onCreateTransaction}
          createDisabled={createDisabled || isReadOnly}
          createDisabledReason={readOnlyReason ?? createDisabledReason}
        />
      </ToolbarStickyShell>

      {shell.isMobileSheetMounted && (
        <MobileFilterPanel
          isOpen={shell.isMobileSheetOpen}
          onClose={shell.closeMobileSheet}
          onExitComplete={shell.finishMobileSheetExit}
          accountOptions={accountOptions}
          categoryOptions={categoryOptions}
          filters={filters}
          setFilter={setFilter}
          refusedDates={refusedDates}
          showAccountFilter={showAccountFilter}
          checksSummarySpan={checksSummarySpan}
          lockedCurrency={lockedCurrency}
        />
      )}
    </>
  )
}
