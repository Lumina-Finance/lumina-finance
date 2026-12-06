import { useEffect, useId, useRef } from 'react'
import { Download } from 'lucide-react'
import { ExportProgress } from '@/components/export/ExportProgress'
import { ModalContentFooter } from '@/components/modal/ContentPanel'
import { FOOTER_BASE_CLASS_NAME } from '@/components/modal/FormFooter'
import { MODAL_INSET_CLASS_NAME } from '@/components/modal/inset'
import type { ModalLevel } from '@/components/modal/Shell'
import { ModalTitledPanel } from '@/components/modal/TitledPanel'
import { useProgressHeldWhileClosing } from '@/hooks/useProgressHeldWhileClosing'
import { CANCEL_EXPORT_LABEL, EXPORT_KEEP_OPEN_NOTE, type ExportProgressState } from '@/utils/exportProgress'

/**
 * Cancel export. With `takeFocus` it takes focus as it appears, for a modal where it replaces the button
 * that started the export, so focus stays on a control rather than falling to the page
 */
function CancelExportButton({
  onCancel,
  className,
  takeFocus,
}: {
  onCancel: () => void
  className: string
  takeFocus: boolean
}) {
  const buttonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (takeFocus) buttonRef.current?.focus({ preventScroll: true })
  }, [takeFocus])

  return (
    <button ref={buttonRef} type="button" className={className} onClick={onCancel}>
      {CANCEL_EXPORT_LABEL}
    </button>
  )
}

/**
 * The footer of a modal showing an export's progress: Cancel export alone, at the right from sm and full
 * width below it, as Cancel sits in the form footers
 */
export function ExportProgressFooter({
  onCancel,
  level = 'page',
  takeFocus = false,
}: {
  onCancel: () => void
  level?: ModalLevel
  /** True where Cancel export replaces the focused button that started the export */
  takeFocus?: boolean
}) {
  return (
    <div
      data-toast-keep-clear
      className={`${FOOTER_BASE_CLASS_NAME} ${MODAL_INSET_CLASS_NAME[level]} sm:justify-end`}
      style={{ borderTop: '1px solid var(--app-border)' }}
    >
      <CancelExportButton
        onCancel={onCancel}
        takeFocus={takeFocus}
        className="app-secondary-button col-span-2 w-full sm:w-auto"
      />
    </div>
  )
}

/** The body of a modal showing an export's progress: the bar, then why the page stays open */
export function ExportProgressBody({
  progress,
  descriptionId,
}: {
  progress: ExportProgressState
  descriptionId?: string
}) {
  return (
    <div className="space-y-4">
      <ExportProgress progress={progress} />
      <p id={descriptionId} className="text-sm leading-6" style={{ color: 'var(--app-text-muted)' }}>
        {EXPORT_KEEP_OPEN_NOTE}
      </p>
    </div>
  )
}

/**
 * The progress an identity check turns into once it has passed and its export runs: the bar and why the
 * page stays open, as in the other progress modals, then Cancel export in the check's own footer
 */
export function ExportProgressStep({ progress, onCancel }: { progress: ExportProgressState; onCancel: () => void }) {
  return (
    <div className="flex flex-col gap-5 max-[1049px]:flex-1">
      <ExportProgressBody progress={progress} />
      <ModalContentFooter>
        <CancelExportButton onCancel={onCancel} takeFocus className="app-secondary-button w-full" />
      </ModalContentFooter>
    </div>
  )
}

/**
 * Shows an export that started without a modal of its own, such as from the Settings menu or the
 * transaction list's export button, while its parts arrive. Closing it cancels the export
 */
export function ExportProgressModal({
  progress,
  title,
  onCancel,
}: {
  /** Where the export stands, or null when none runs */
  progress: ExportProgressState | null
  title: string
  onCancel: () => void
}) {
  const titleId = useId()
  const descriptionId = useId()
  const open = progress !== null
  const { shown, clear } = useProgressHeldWhileClosing(progress, open)

  return (
    <ModalTitledPanel
      open={open}
      onClose={onCancel}
      onExitComplete={clear}
      titleId={titleId}
      descriptionId={descriptionId}
      eyebrow="Export"
      title={title}
      RailIcon={Download}
      railLabel="Export"
      footer={<ExportProgressFooter onCancel={onCancel} />}
    >
      {shown && <ExportProgressBody progress={shown} descriptionId={descriptionId} />}
    </ModalTitledPanel>
  )
}
