import { NavigationBrand } from '@/components/navigation/parts/Brand'
import { START_STEPS, type StartStep } from './protocol'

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

// Why the demo couldn't start, by the step it failed on: the steps before the server's start load
// files, and the rest run the server
const FAILURE_REASONS: Record<LoadingStep, string> = {
  database: "Oops, the demo's files didn't finish loading. Please reload to try again.",
  python: "Oops, the demo's files didn't finish loading. Please reload to try again.",
  libraries: "Oops, the demo's files didn't finish loading. Please reload to try again.",
  server: 'Oops, something went wrong while the demo was starting. Please reload to try again.',
  'signing-in': 'Oops, something went wrong while the demo was starting. Please reload to try again.',
}

type DemoLoadingScreenProps = {
  step: LoadingStep
  /** Whether the demo couldn't start, on the step it was on */
  failed?: boolean
}

/**
 * Covers the page while the demo's server starts, with the brand, a bar for how far along the start
 * is and the step it is on
 */
export function DemoLoadingScreen({ step, failed = false }: DemoLoadingScreenProps) {
  // The bar shows the steps done, so it fills as the last one finishes rather than before
  const done = BAR_STEPS.indexOf(step)
  const percent = Math.round((done / BAR_STEPS.length) * 100)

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
            className="h-1.5 w-full overflow-hidden rounded-full"
            style={{ background: 'var(--app-border)' }}
            role="progressbar"
            aria-label="Starting the demo"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-valuetext={STEP_LABELS[step]}
          >
            <div
              className="h-full rounded-full transition-[width] motion-reduce:transition-none"
              style={{ background: 'var(--app-accent)', width: `${percent}%` }}
            />
          </div>
          <p
            className="text-[0.6875rem] font-medium uppercase tracking-[0.18em] min-[730px]:text-xs min-[730px]:tracking-[0.2em]"
            style={{ color: 'var(--app-text-muted)' }}
            aria-live="polite"
          >
            {STEP_LABELS[step]}
          </p>
        </div>
      )}
    </main>
  )
}
