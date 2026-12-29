import type { ReactNode, RefObject } from 'react'
import { Plus, type LucideIcon } from 'lucide-react'
import { IconLabel } from '@/components/IconLabel'
import { getDesktopControlsClearanceClassName } from '@/components/list-controls/toolbarStyles'
import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'
import { joinClassNames } from '@/utils/classNames'

type DesktopToolbarControlsProps = {
  controlsRef: RefObject<HTMLDivElement | null>
  filterGroupRef: RefObject<HTMLDivElement | null>
  createMeasureRef: RefObject<HTMLButtonElement | null>
  desktopInlineLayout: boolean
  desktopCreateStacked: boolean

  // Whether the toolbar is stuck where the fixed mobile navigation toggle would cover the end of its
  // top row
  isTopRowAtMenuButton: boolean

  // The domain-specific filter glass panel slotted into the filter group, alongside anything else
  // the list puts on that side of the row. Everything in here is measured as it renders, since the
  // hook reads the filter group's own children
  filterPanel: ReactNode
  createLabel: string

  // A plus unless the action does something other than add
  CreateIcon?: LucideIcon
  onCreate: () => void
  createDisabled?: boolean
  createDisabledReason?: string
}

/**
 * Renders the desktop toolbar's filter slot and create action shared by the account and transaction
 * lists, plus the hidden measurement twin of the create button the toolbar layout hook reads to
 * decide when the row wraps
 */
export function DesktopToolbarControls({
  controlsRef,
  filterGroupRef,
  createMeasureRef,
  desktopInlineLayout,
  desktopCreateStacked,
  isTopRowAtMenuButton,
  filterPanel,
  createLabel,
  CreateIcon = Plus,
  onCreate,
  createDisabled = false,
  createDisabledReason,
}: DesktopToolbarControlsProps) {
  // A plus fills only two thirds of its box, where most icons fill nearly all of theirs. Any other icon
  // takes a smaller box, so its drawing is about as tall as the plus and does not outweigh the word
  const createIconSize = CreateIcon === Plus ? 18 : 14

  return (
    <div
      ref={controlsRef}
      className={joinClassNames(
        'relative hidden w-full flex-wrap items-center gap-3 min-[750px]:flex',
        desktopInlineLayout && 'min-[750px]:w-auto min-[750px]:flex-none min-[750px]:flex-nowrap',
        getDesktopControlsClearanceClassName(isTopRowAtMenuButton, desktopInlineLayout),
      )}
    >
      <div
        ref={filterGroupRef}
        className={`flex min-w-0 flex-1 flex-wrap items-center gap-3 ${desktopInlineLayout ? 'min-[750px]:flex-none min-[750px]:flex-nowrap' : ''} ${desktopCreateStacked ? 'justify-between' : ''}`}
      >
        {filterPanel}
      </div>

      {/* Deliberately a step under the 44px the search field and the collapsed filter pill take. The
          row is tuned to look even rather than to measure even, so this is a compromise and not an
          oversight: do not square it up with the rest. The invisible twin below is measured by the
          toolbar to decide when the row wraps, so any height change has to happen on both */}
      <DisabledReasonButton
        className={`app-glass-button-primary app-fade-label-only h-10 shrink-0 ${desktopCreateStacked ? 'basis-full justify-center' : 'w-auto'}`}
        onClick={onCreate}
        disabled={createDisabled}
        disabledReason={createDisabled ? createDisabledReason : undefined}
      >
        <IconLabel>
          <CreateIcon size={createIconSize} aria-hidden />
          <span>{createLabel}</span>
        </IconLabel>
      </DisabledReasonButton>
      <button
        ref={createMeasureRef}
        type="button"
        className="app-glass-button-primary pointer-events-none invisible absolute h-10 w-auto shrink-0"
        tabIndex={-1}
        aria-hidden
      >
        <IconLabel>
          <CreateIcon size={createIconSize} aria-hidden />
          <span>{createLabel}</span>
        </IconLabel>
      </button>
    </div>
  )
}
