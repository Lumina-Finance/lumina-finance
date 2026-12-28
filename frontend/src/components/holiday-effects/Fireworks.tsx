import { useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { createShow, drawShow, FIREWORKS_SECONDS } from '@/components/holiday-effects/fireworksShow'
import { useDialogFocus } from '@/components/modal/focus'
import { registerOpenModal, unregisterOpenModal } from '@/components/modal/stack'
import { useBodyScrollLock } from '@/hooks/useBodyScrollLock'

// Sharper than this costs drawing time and shows no difference on moving sparks
const MAX_PIXEL_RATIO = 1.5

const FADE_SECONDS = 0.7
const FADE_EASE = [0.22, 1, 0.36, 1] as const

/**
 * Plays one show on a canvas filling the window, and reports when the last spark is out
 */
function FireworksCanvas({ onEnd }: { onEnd: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return

    const show = createShow()
    let startedAt: number | null = null
    let frame = requestAnimationFrame(function draw(now) {
      startedAt ??= now
      const seconds = (now - startedAt) / 1000
      if (seconds >= FIREWORKS_SECONDS) {
        onEnd()
        return
      }

      const ratio = Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO)
      const { clientWidth, clientHeight } = canvas
      if (canvas.width !== Math.round(clientWidth * ratio) || canvas.height !== Math.round(clientHeight * ratio)) {
        canvas.width = Math.round(clientWidth * ratio)
        canvas.height = Math.round(clientHeight * ratio)
        context.scale(ratio, ratio)
      }
      drawShow(context, show, seconds, clientWidth, clientHeight)
      frame = requestAnimationFrame(draw)
    })
    return () => cancelAnimationFrame(frame)
  }, [onEnd])

  return <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden />
}

/**
 * Covers the whole window with gold fireworks and a New Year greeting, over the page dimmed and blurred.
 * A click, a tap or Escape ends them early
 *
 * The blur is the one every dialogue puts on the page behind it. That page is still, so it is blurred once
 * and the sparks moving over it never blur it again
 */
export function Fireworks({ playing, onEnd }: { playing: boolean; onEnd: () => void }) {
  const token = useId()
  const titleId = useId()
  const overlayRef = useRef<HTMLDivElement>(null)

  useBodyScrollLock(playing)
  useEffect(() => {
    if (!playing) return
    registerOpenModal(token)
    return () => unregisterOpenModal(token)
  }, [playing, token])
  // Marks the page as still only while the dark fully covers it, so nothing on it is seen to change
  useEffect(() => {
    if (!playing) return
    const timer = setTimeout(() => document.body.classList.add('app-behind-fireworks'), FADE_SECONDS * 1000)
    return () => {
      clearTimeout(timer)
      document.body.classList.remove('app-behind-fireworks')
    }
  }, [playing])
  useDialogFocus(playing, overlayRef, token, onEnd, false)

  return createPortal(
    <AnimatePresence>
      {playing && (
        <motion.div
          ref={overlayRef}
          role="dialog"
          aria-modal
          aria-labelledby={titleId}
          tabIndex={-1}
          className="app-fireworks z-modal"
          onClick={onEnd}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: FADE_SECONDS, ease: FADE_EASE }}
        >
          <FireworksCanvas onEnd={onEnd} />
          <motion.h2
            id={titleId}
            className="app-fireworks-title"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 1, duration: 1.2, ease: 'easeOut' }}
          >
            Happy New Year!
          </motion.h2>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  )
}
