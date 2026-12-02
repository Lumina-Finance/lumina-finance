import { KeyRound } from 'lucide-react'
import { ModalContentFooter, ModalContentPanel } from '@/components/modal/ContentPanel'
import { MODAL_TITLE_CLASS_NAME } from '@/components/modal/Rail'

interface PasskeyAddedModalProps {
  open: boolean
  onClose: () => void
}

/**
 * Tells someone who added another passkey that the recovery codes they already have cover it
 *
 * Opens over the multi-factor dialogue, so it is a stacked panel. It has nothing to cancel, so its footer
 * holds the one button that closes it
 */
export function PasskeyAddedModal({ open, onClose }: PasskeyAddedModalProps) {
  return (
    <ModalContentPanel
      open={open}
      onClose={onClose}
      titleId="passkey-added-title"
      level="stacked"
      RailIcon={KeyRound}
      railLabel="Passkey"
      phoneHeader
    >
      {/* Drawn as the step-up check is, so the dialogues of one flow read as one kind of dialogue */}
      <div className="flex flex-col gap-1 max-[1049px]:gap-5">
        <div className="app-modal-phone-header">
          <p
            className="app-modal-phone-eyebrow mb-2 text-xs font-semibold uppercase"
            style={{ color: 'var(--app-accent)' }}
          >
            Passkey
          </p>
          <h3 id="passkey-added-title" className={MODAL_TITLE_CLASS_NAME}>
            Passkey added
          </h3>
        </div>
        <p className="text-sm" style={{ color: 'var(--app-text-muted)' }}>
          Your existing recovery codes also cover it, so there are no new codes to save.
        </p>
      </div>
      <ModalContentFooter>
        <div className="flex justify-center">
          <button type="button" onClick={onClose} className="app-primary-button w-full">
            Done
          </button>
        </div>
      </ModalContentFooter>
    </ModalContentPanel>
  )
}
