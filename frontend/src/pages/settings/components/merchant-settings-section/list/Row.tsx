import { Check, Pencil, Trash2, X } from 'lucide-react'
import { PendingLabel } from '@/components/loading/PendingLabel'
import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'
import { HintButton } from '@/components/tooltips/HintButton'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import { motion } from 'motion/react'
import type { Category } from '@/api/categories'
import type { Merchant } from '@/api/merchants'
import type { DropdownOption } from '@/components/dropdown/Dropdown'
import InlineMerchantEdit from '@/pages/settings/components/merchant-settings-section/editors/InlineEdit'
import {
  MERCHANT_ROW_EXIT,
  MERCHANT_ROW_EXIT_TRANSITION,
} from '@/pages/settings/components/merchant-settings-section/constants'
import { categoryName, scopeLabel } from '@/pages/settings/components/merchant-settings-section/utils'

/**
 * One merchant in the desktop settings table, showing its name, scope and default category
 * alongside the edit and delete controls
 *
 * Deleting asks for a second click on the row itself, confirming or cancelling in place, rather
 * than opening a separate modal
 */
export default function MerchantRow({
  categoryById,
  categoryOptions,
  defaultCategoryLabelledBy,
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
  defaultCategoryLabelledBy: string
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
      <InlineMerchantEdit
        categoryOptions={categoryOptions}
        defaultCategoryLabelledBy={defaultCategoryLabelledBy}
        merchant={merchant}
        isLast={isLast}
        onCancel={onEditCancel}
      />
    )
  }

  return (
    <motion.tr
      layout={!shouldReduceMotion}
      exit={shouldReduceMotion ? { opacity: 0 } : MERCHANT_ROW_EXIT}
      transition={shouldReduceMotion ? { duration: 0.12 } : MERCHANT_ROW_EXIT_TRANSITION}
      style={{ borderBottom: isLast ? 'none' : '1px solid var(--app-border)' }}
    >
      <td className="min-w-[8rem] max-w-[14rem] py-3 pl-4 pr-6 align-middle">
        <p className="truncate font-medium">{merchant.name}</p>
        <p className="truncate text-xs" style={{ color: 'var(--app-text-muted)' }}>
          {scopeLabel(merchant)}
        </p>
      </td>
      <td className="min-w-0 py-3 pr-4 align-middle">
        <p className="truncate font-medium">{categoryName(categoryById, merchant.default_category_id)}</p>
      </td>
      <td className="py-3 pr-4 align-middle">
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
      </td>
    </motion.tr>
  )
}
