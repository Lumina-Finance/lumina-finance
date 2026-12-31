import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { NavigationBrand } from '@/components/navigation/parts/Brand'
import { START_STEPS, type StartStep } from './protocol'
import './LoadingScreen.css'

// What the screen says while each step runs, in the visitor's words
const STEP_LABELS: Record<StartStep | 'signing-in', string> = {
  database: 'Loading the demo data',
  python: 'Loading the app',
  libraries: 'Loading the app',
  server: 'Starting the app',
  'signing-in': 'Opening your dashboard',
}

// The steps the bar counts, the sign-in last
const BAR_STEPS = [...START_STEPS, 'signing-in'] as const

export type LoadingStep = (typeof BAR_STEPS)[number]

// How full the bar is once that many steps are done, in percent
const getBarPercent = (done: number) => Math.round((done / BAR_STEPS.length) * 100)

// Why the demo couldn't start, by the step it failed on: the steps before the server's start load
// files, and the rest run the server
const FAILURE_REASONS: Record<LoadingStep, string> = {
  database: "Oops, the demo's files didn't finish loading. Please reload to try again.",
  python: "Oops, the demo's files didn't finish loading. Please reload to try again.",
  libraries: "Oops, the demo's files didn't finish loading. Please reload to try again.",
  server: 'Oops, something went wrong while the demo was starting. Please reload to try again.',
  'signing-in': 'Oops, something went wrong while the demo was starting. Please reload to try again.',
}

// How long the lighter fill takes to grow and fade once, in milliseconds
const STEP_CYCLE_MS = 1500

// The fewest times the lighter fill plays on a step the bar shows, so a quick step still reads as a
// repeating movement
const STEP_MIN_CYCLES = 2

type DemoLoadingScreenProps = {
  step: LoadingStep
  /** Whether the demo couldn't start, on the step it was on */
  failed?: boolean
  /** Given once the demo is ready, and called when the screen has shown that last step in full */
  onFinished?: () => void
}

/**
 * The step the screen shows. It moves on to the one the start has reached only once the lighter fill
 * has played its fewest cycles, and then only as a cycle ends, so the fill is never cut off. The cycles
 * are timed by the fill's own animation, since that animation starts late in a tab nobody has looked at
 * yet
 */
function useShownStep(step: LoadingStep, fill: RefObject<HTMLDivElement | null>, onFinished?: () => void): LoadingStep {
  const [shownStep, setShownStep] = useState(step)

  useEffect(() => {
    if (shownStep === step && !onFinished) return

    // With reduced motion the fill has no animation, and in a background tab nobody sees one
    const [animation] = fill.current?.getAnimations() ?? []
    const getPlayedMs = () => Number(animation?.currentTime ?? 0)
    const cycleEndMs = Math.max(STEP_MIN_CYCLES, Math.floor(getPlayedMs() / STEP_CYCLE_MS) + 1) * STEP_CYCLE_MS
    let timer: ReturnType<typeof setTimeout>
    const moveAtCycleEnd = () => {
      // Reduced motion turned on during the wait cancels the animation, and a cancelled one has no time
      const leftMs = animation?.currentTime != null && !document.hidden ? cycleEndMs - getPlayedMs() : 0
      if (leftMs > 0) timer = setTimeout(moveAtCycleEnd, leftMs)
      else if (shownStep === step) onFinished?.()
      else setShownStep(step)
    }
    timer = setTimeout(moveAtCycleEnd)
    return () => clearTimeout(timer)
  }, [shownStep, step, fill, onFinished])

  return shownStep
}

/**
 * Covers the page while the demo's server starts, with the brand, a bar for how far along the start
 * is and the step it is on
 */
export function DemoLoadingScreen({ step, failed = false, onFinished }: DemoLoadingScreenProps) {
  const stepFill = useRef<HTMLDivElement>(null)
  const shownStep = useShownStep(step, stepFill, onFinished)

  // The solid fill shows the steps done, so it fills as the last one finishes rather than before
  const done = BAR_STEPS.indexOf(shownStep)
  const percent = getBarPercent(done)

  return (
    <main
      className="fixed inset-0 flex flex-col items-center justify-center gap-8 px-6 text-center"
      style={{ backgroundColor: 'var(--app-bg)', color: 'var(--app-text)' }}
    >
      {/* The eye centres on the word more than on the brand's drawn edges, since the logo beside it is small.
          So the brand moves left until it sits halfway between the two: centred by its edges, it would
          move 5px, and centred by its word, 22px */}
      <div className="-translate-x-3.5">
        <NavigationBrand />
      </div>
      {failed ? (
        <div role="alert" className="flex max-w-sm flex-col items-center gap-4">
          <p className="text-sm text-pretty" style={{ color: 'var(--app-text-muted)' }}>
            {FAILURE_REASONS[step]}
          </p>
          <button type="button" className="app-primary-button h-9 px-4 text-sm" onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      ) : (
        <div className="flex w-72 max-w-full flex-col items-center gap-3">
          <div
            className="relative h-1.5 w-full overflow-hidden rounded-full"
            style={{ background: 'var(--app-border)' }}
            role="progressbar"
            aria-label="Starting the demo"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-valuetext={STEP_LABELS[shownStep]}
          >
            {/* Keyed by the step, so each step's fill starts from that step's own beginning */}
            <div
              key={shownStep}
              ref={stepFill}
              className="demo-loading-step-fill"
              style={
                {
                  '--demo-step-start': `${percent}%`,
                  '--demo-step-end': `${getBarPercent(done + 1)}%`,
                  '--demo-step-cycle': `${STEP_CYCLE_MS}ms`,
                } as CSSProperties
              }
              aria-hidden="true"
              data-testid="loading-step-fill"
            />
            {/* Positioned too, so it draws over the lighter fill */}
            <div
              className="relative h-full rounded-full transition-[width] motion-reduce:transition-none"
              style={{ background: 'var(--app-accent)', width: `${percent}%` }}
            />
          </div>
          <p
            className="text-[0.6875rem] font-medium uppercase tracking-[0.18em] min-[730px]:text-xs min-[730px]:tracking-[0.2em]"
            style={{ color: 'var(--app-text-muted)' }}
            aria-live="polite"
          >
            {STEP_LABELS[shownStep]}
          </p>
        </div>
      )}
    </main>
  )
}
