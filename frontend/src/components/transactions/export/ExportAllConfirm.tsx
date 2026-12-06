import { useId } from 'react'
import { Download } from 'lucide-react'
import { ExportProgressBody, ExportProgressFooter } from '@/components/export/ExportProgressModal'
import { useProgressHeldWhileClosing } from '@/hooks/useProgressHeldWhileClosing'
import { ModalFormFooter } from '@/components/modal/FormFooter'
import { ModalTitledPanel } from '@/components/modal/TitledPanel'
import type { ExportProgressState } from '@/utils/exportProgress'

type ExportAllConfirmProps = {
  open: boolean
  /** Where the export stands once confirmed, or null before then. While it is set, the question shows the export's progress */
  progress: ExportProgressState | null
  onConfirm: () => void
  onCancel: () => void
  /** Stops the export the question started */
  onCancelExport: () => void
}

/**
 * Asks before the whole transaction history downloads, which is what the export button saves when
 * nothing narrows the list and nothing is ticked, then shows that export's progress in the same modal
 *
 * Nothing is written, so Cancel sits left of the primary button as in any non-destructive
 * confirmation. A narrowed or ticked export never asks, since its button names what it saves
 */
export function ExportAllConfirm({
  open,
  progress: liveProgress,
  onConfirm,
  onCancel,
  onCancelExport,
}: ExportAllConfirmProps) {
  const titleId = useId()
  const descriptionId = useId()
  const { shown: progress, clear } = useProgressHeldWhileClosing(liveProgress, open)

  return (
    <ModalTitledPanel
      open={open}
      onClose={liveProgress ? onCancelExport : onCancel}
      onExitComplete={clear}
      titleId={titleId}
      descriptionId={descriptionId}
      eyebrow="Export"
      title={progress ? 'Exporting all your transactions' : 'Download all your transactions?'}
      RailIcon={Download}
      railLabel="Export"
      footer={
        progress ? (
          <ExportProgressFooter onCancel={onCancelExport} takeFocus />
        ) : (
          <ModalFormFooter
            submitLabel="Download all"
            submitDisabled={false}
            submitWidthClassName="w-full sm:w-auto"
            onCancel={onCancel}
            onPrimary={onConfirm}
          />
        )
      }
    >
      {progress ? (
        <ExportProgressBody progress={progress} descriptionId={descriptionId} />
      ) : (
        <p id={descriptionId} className="text-sm leading-6" style={{ color: 'var(--app-text)' }}>
          To export only some, cancel and search or filter the list first.
        </p>
      )}
    </ModalTitledPanel>
  )
}
