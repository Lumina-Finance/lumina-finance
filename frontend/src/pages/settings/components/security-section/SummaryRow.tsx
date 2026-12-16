import type { ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Reveal, RevealContent } from '@/pages/settings/components/security-section/Reveal'
import { QUICK_EASE_S } from '@/utils/widthEase'

interface SettingsSummaryRowProps {
  icon: ReactNode
  title: ReactNode
  detail?: ReactNode
  // The row's one button. False while Discard and Save stand in for it, and left out for a row that
  // never has one
  action?: ReactNode
  // Shown under the row's text when the row is opened, such as the password fields
  children?: ReactNode
}

/**
 * One row of the Security list: a small icon, the setting's name with its state under it, and one button.
 * Anything the row opens, such as fields to fill in, grows open under the name and the button, and the button
 * fades as its height eases, so nothing under it jumps on a phone, where it sits on a line of its own
 */
export function SettingsSummaryRow({ icon, title, detail, action, children }: SettingsSummaryRowProps) {
  const reducedMotion = useReducedMotion()

  return (
    <div className="settings-summary-row">
      <span className="settings-summary-icon" aria-hidden>
        {icon}
      </span>
      <div className="min-w-0 space-y-0.5">
        <h3 className="settings-summary-title">{title}</h3>
        {detail && <div className="settings-summary-detail">{detail}</div>}
      </div>
      {action !== undefined && (
        <div className="settings-summary-action">
          <AnimatePresence initial={false}>
            {action ? (
              <motion.div
                key="action"
                initial={{ opacity: 0, height: 0, overflow: 'hidden' }}
                animate={{ opacity: 1, height: 'auto', transitionEnd: { overflow: 'visible' } }}
                exit={{ opacity: 0, height: 0, overflow: 'hidden' }}
                transition={{ duration: reducedMotion ? 0 : QUICK_EASE_S }}
              >
                <RevealContent>{action}</RevealContent>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      )}
      <Reveal className="settings-summary-body" innerClassName="pt-5">
        {children}
      </Reveal>
    </div>
  )
}
