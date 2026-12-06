import type { ReactNode } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { CONTENT_EASE_CURVE } from '@/utils/widthEase'

// The bar never draws empty once it has a share, so work that has only begun still shows where it fills
const MIN_FILL_PERCENT = 4
const FILL_TRANSITION = { duration: 0.45, ease: CONTENT_EASE_CURVE } as const

/**
 * A long wait's progress: a heading with a detail at its right, a bar that eases out as it fills, and a
 * note under it. With `swept`, a light band crosses the fill while the work runs, or crosses the empty bar
 * while the share is still unknown
 */
export function ProgressBar({
  label,
  color,
  heading,
  detail,
  fraction,
  value,
  swept = false,
  announced = false,
  note,
}: {
  /** The bar's accessible name, such as Import or Export */
  label: string
  /** The colour token the fill takes, with the track a light mix of it */
  color: string
  heading: ReactNode
  /** Shown at the heading's right, such as a count or a percentage */
  detail?: ReactNode
  /** The share done from 0 to 1, or null while it is unknown */
  fraction: number | null
  /** What the bar reports to assistive technology */
  value: { now?: number; max: number; text?: string }
  swept?: boolean
  /** True to announce each new heading, for a wait the person watches in a modal */
  announced?: boolean
  note: ReactNode
}) {
  const prefersReducedMotion = useReducedMotion()

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
        <span role={announced ? 'status' : undefined} style={{ color: 'var(--app-text)' }}>
          {heading}
        </span>
        {detail}
      </div>
      <div
        className="relative h-1.5 overflow-hidden rounded-full"
        style={{ background: `color-mix(in srgb, ${color} 18%, transparent)` }}
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={value.max}
        aria-valuenow={value.now}
        aria-valuetext={value.text}
      >
        {fraction === null ? (
          swept && (
            <span
              className="app-progress-sweep absolute inset-y-0 left-0 w-1/4 rounded-full"
              style={{ background: `color-mix(in srgb, ${color} 60%, transparent)` }}
              aria-hidden
            />
          )
        ) : (
          <motion.div
            className="relative h-full overflow-hidden rounded-full"
            style={{ background: color }}
            initial={false}
            animate={{ width: `${Math.max(fraction * 100, MIN_FILL_PERCENT)}%` }}
            transition={prefersReducedMotion ? { duration: 0 } : FILL_TRANSITION}
          >
            {swept && (
              <span
                className="app-progress-sweep absolute inset-y-0 left-0 w-1/4"
                // White in both themes, since no token is a light shade over a fill in dark as well as light
                style={{
                  background:
                    'linear-gradient(90deg, transparent, color-mix(in srgb, white 45%, transparent), transparent)',
                }}
                aria-hidden
              />
            )}
          </motion.div>
        )}
      </div>
      <p className="text-xs" style={{ color: 'var(--app-text-muted)' }}>
        {note}
      </p>
    </div>
  )
}
