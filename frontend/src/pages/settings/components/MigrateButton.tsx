import type { ReactNode } from 'react'
import { useActionClosedReason } from '@/api/action-status'
import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'

type MigrateButtonProps = {
  onMigrate: () => void
  children: ReactNode
}

/**
 * Button that opens the migrate page, beside the settings tabs and under the narrow screen's section list,
 * each of which draws its own icon and label. While the server has paused moving a history over from
 * another app it is greyed with the server's sentence
 */
export default function MigrateButton({ onMigrate, children }: MigrateButtonProps) {
  const pausedReason = useActionClosedReason('import_migration')

  return (
    <DisabledReasonButton className="app-nav-link" onClick={onMigrate} disabledReason={pausedReason}>
      {children}
    </DisabledReasonButton>
  )
}
