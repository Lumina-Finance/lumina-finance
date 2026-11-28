import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import Toast, { type ShownToast, type ToastMessage } from '@/components/feedback/Toast'
import { ToastContext, type ToastValue } from '@/contexts/ToastContext'

// Long enough to read a sentence without the message becoming furniture
const TOAST_VISIBLE_MS = 6000

/**
 * Holds the one message showing in the bottom-right corner, so any page can raise one without owning
 * the markup or the dismissal timer
 *
 * Only one shows at a time. A second message replaces the first rather than stacking, since these
 * report the action the user just took and an older one is already answered. Each message is numbered,
 * so one raised while another shows, even with the same text, leaves and arrives again, and a person
 * repeating an action sees that the app answered it
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ShownToast | null>(null)
  const timeoutRef = useRef<number | undefined>(undefined)
  const shownCount = useRef(0)

  const clearTimer = useCallback(() => {
    if (timeoutRef.current !== undefined) window.clearTimeout(timeoutRef.current)
    timeoutRef.current = undefined
  }, [])

  useEffect(() => clearTimer, [clearTimer])

  const dismissToast = useCallback(() => {
    clearTimer()
    setToast(null)
  }, [clearTimer])

  const showToast = useCallback(
    (next: ToastMessage) => {
      clearTimer()
      shownCount.current += 1
      setToast({ ...next, id: shownCount.current })
      timeoutRef.current = window.setTimeout(() => setToast(null), TOAST_VISIBLE_MS)
    },
    [clearTimer],
  )

  const value = useMemo<ToastValue>(() => ({ showToast, dismissToast }), [dismissToast, showToast])

  return (
    <ToastContext.Provider value={value}>
      {children}
      <Toast toast={toast} onDismiss={dismissToast} />
    </ToastContext.Provider>
  )
}
