import { Check, Pencil, Trash2, X } from 'lucide-react'
import { PendingLabel } from '@/components/loading/PendingLabel'
import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'
import { HintButton } from '@/components/tooltips/HintButton'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import { motion } from 'motion/react'
import type { Category } from '@/api/categories'
import type { Merchant } from '@/api/merchants'
import type { DropdownOption } from '@/components/dropdown/Dropdown'
import MarqueeText from '@/components/display/MarqueeText'
import MobileInlineMerchantEdit from '@/pages/settings/components/merchant-settings-section/editors/MobileInlineEdit'
import {
  MERCHANT_ROW_EXIT,
  MERCHANT_ROW_EXIT_TRANSITION,
} from '@/pages/settings/components/merchant-settings-section/constants'
import { categoryName, scopeLabel } from '@/pages/settings/components/merchant-settings-section/utils'

/**
 * One merchant in the mobile settings list, showing its name, scope and default category
 * alongside the edit and delete controls
 *
 * Deleting asks for a second tap on the row itself, confirming or cancelling in place, rather
 * than opening a separate modal
 */
export default function MobileMerchantRow({
  categoryById,
  categoryOptions,
  confirmingDelete,
  deleting,
  isEditing,
  isLast,
  merchant,
  shouldReduceMotion,
  onDeleteCancel,
  onDeleteConfirm,
  onDeleteRequest,
  onEdit,
  onEditCancel,
}: {
  categoryById: Map<string, Category>
  categoryOptions: DropdownOption[]
  confirmingDelete: boolean
  deleting: boolean
  isEditing: boolean
  isLast: boolean
  merchant: Merchant
  shouldReduceMotion: boolean | null
  onDeleteCancel: () => void
  onDeleteConfirm: (merchant: Merchant) => void | Promise<void>
  onDeleteRequest: (merchant: Merchant) => void
  onEdit: (merchant: Merchant) => void
  onEditCancel: () => void
}) {
  const readOnlyReason = useReadOnlyReason()
  if (isEditing) {
    return (
      <MobileInlineMerchantEdit
        categoryOptions={categoryOptions}
        merchant={merchant}
        isLast={isLast}
        onCancel={onEditCancel}
      />
    )
  }

  return (
    <motion.div
      layout={!shouldReduceMotion}
      exit={shouldReduceMotion ? { opacity: 0 } : MERCHANT_ROW_EXIT}
      transition={shouldReduceMotion ? { duration: 0.12 } : MERCHANT_ROW_EXIT_TRANSITION}
      className="app-marquee-trigger py-3"
      style={{ borderBottom: isLast ? 'none' : '1px solid var(--app-border)' }}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2">
        <div className="min-w-0">
          <MarqueeText active className="font-medium">
            {merchant.name}
          </MarqueeText>
          <p className="truncate text-xs" style={{ color: 'var(--app-text-muted)' }}>
            {scopeLabel(merchant)}
          </p>
        </div>
        <div className="flex justify-end gap-1.5">
          {confirmingDelete ? (
            <>
              <HintButton
                className="app-icon-button"
                disabled={deleting}
                onClick={onDeleteCancel}
                aria-label={`Cancel deleting ${merchant.name}`}
                hint="Cancel"
              >
                <X size={16} aria-hidden />
              </HintButton>
              <HintButton
                className="app-icon-button"
                disabled={deleting}
                onClick={() => onDeleteConfirm(merchant)}
                aria-label={`Confirm delete ${merchant.name}`}
                hint="Confirm delete"
              >
                <PendingLabel pending={deleting} name="Deleting">
                  <Check size={16} aria-hidden />
                </PendingLabel>
              </HintButton>
            </>
          ) : (
            <>
              <DisabledReasonButton
                className="app-icon-button"
                onClick={() => onEdit(merchant)}
                aria-label={`Edit ${merchant.name}`}
                hint="Edit merchant"
                disabledReason={readOnlyReason}
              >
                <Pencil size={16} aria-hidden />
              </DisabledReasonButton>
              <DisabledReasonButton
                className="app-icon-button"
                onClick={() => onDeleteRequest(merchant)}
                aria-label={`Delete ${merchant.name}`}
                hint="Delete merchant"
                disabledReason={readOnlyReason}
              >
                <Trash2 size={16} aria-hidden />
              </DisabledReasonButton>
            </>
          )}
        </div>
        <div className="col-span-2 min-w-0">
          <span
            className="inline-flex max-w-full rounded-md px-2.5 py-1 text-sm font-medium"
            style={{
              background: 'var(--app-input-bg)',
              color: 'var(--app-text-muted)',
              border: '1px solid var(--app-input-border)',
            }}
          >
            <span className="truncate">{categoryName(categoryById, merchant.default_category_id)}</span>
          </span>
        </div>
      </div>
    </motion.div>
  )
}
