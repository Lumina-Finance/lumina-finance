import { useEffect, useId, useRef, type RefObject } from 'react'
import { AlertCircle, CheckCircle2, CircleStop, LoaderCircle } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import type { Variants } from 'motion/react'
import type { ImportOverlayPhase, ImportProgressStep, ImportProgressStepStatus } from '@/pages/imports/types'
import { useDialogFocus } from '@/components/modal/focus'
import { registerOpenModal, unregisterOpenModal } from '@/components/modal/stack'
import { useBodyScrollLock } from '@/hooks/useBodyScrollLock'
import { useFlowWording } from '@/pages/imports/utils/flowWording'

const OVERLAY_BACKGROUND = 'var(--app-bg)'
const OVERLAY_TEXT = 'var(--app-text)'
const OVERLAY_MUTED_TEXT = 'var(--app-text-muted)'
const OVERLAY_ACCENT = 'var(--app-accent)'
const OVERLAY_SUCCESS = 'var(--app-positive)'
const OVERLAY_ERROR = 'var(--app-negative)'
const OVERLAY_WARNING = 'var(--app-warning-text)'
/**
 * Covers the imports page and nothing else, so this orders it only against the rest of that page and
 * competes with nothing outside it, which is why it is not a level on the app's stacking scale.
 * app-page-content is a stacking context twice over on this route, through the isolation it always
 * carries and through the `fixed inset-0 z-focused-page` the imports page takes
 */
const OVERLAY_Z_INDEX = 90

const OVERLAY_EASE: [number, number, number, number] = [0.25, 0.1, 0.25, 1]
const OVERLAY_SPRING_EASE: [number, number, number, number] = [0.16, 1, 0.3, 1]
const overlayButtonClass = 'h-10 w-full box-border whitespace-nowrap leading-none sm:w-auto'

/**
 * How the stage list reads each status, with the accent marking a stage that
 * landed so the three statuses stay apart without relying on motion
 */
const STEP_STATUS_COLOUR: Record<ImportProgressStepStatus, string> = {
  active: OVERLAY_TEXT,
  done: OVERLAY_ACCENT,
  queued: OVERLAY_MUTED_TEXT,
}

const STEP_TRAVEL_DURATION = 0.28

/**
 * How long the strike takes to draw across a finished stage
 *
 * IMPORT_RUN_STAGE_CROSS_OFF_MS is how long the stage is held struck off,
 * so it has to stay clear of this or the line would leave part drawn
 */
const STEP_STRIKE_DURATION = 0.42

const STEP_DOT_STAGGER_SECONDS = 0.12
const STEP_DOT_JUMP_SECONDS = 0.45

/** Pause between hops so the wave reads as a cycle rather than a constant bounce */
const STEP_DOT_REPEAT_DELAY_SECONDS = 0.4

/** Length of one hop-and-rest cycle, matching the import-stage-dot-hop keyframes in tailwind.css */
const STEP_DOT_CYCLE_SECONDS = STEP_DOT_JUMP_SECONDS + STEP_DOT_REPEAT_DELAY_SECONDS

const STEP_DOT_SEATS = [0, 1, 2]

/**
 * Length of one full dot wave in milliseconds, from the last dot's stagger
 * through its hop and the rest that follows
 *
 * Stage floors elsewhere key off this so a stage is never struck off before
 * its dots finish a full cycle
 */
export const STEP_DOT_WAVE_MS = ((STEP_DOT_SEATS.length - 1) * STEP_DOT_STAGGER_SECONDS + STEP_DOT_CYCLE_SECONDS) * 1000

const contentVariants: Variants = {
  hidden: { opacity: 0, y: 16, filter: 'blur(5px)' },
  visible: {
    opacity: 1,
    y: 0,
    filter: 'blur(0px)',
    transition: {
      delayChildren: 0.04,
      duration: 0.34,
      ease: OVERLAY_EASE,
      staggerChildren: 0.075,
    },
  },
  exit: {
    opacity: 0,
    y: -12,
    filter: 'blur(5px)',
    transition: { duration: 0.2, ease: 'easeIn' },
  },
}

// Only ever put on an element the app does not style with a CSS transition, which is why every
// button here is a plain one inside a wrapper carrying these rather than carrying them itself. The
// app button classes transition every property, so a transition would chase the opacity and
// transform written here each frame and settle again once the animation stopped, which reads as
// the button flickering as it lands
const itemVariants: Variants = {
  hidden: { opacity: 0, y: 10, filter: 'blur(4px)' },
  visible: {
    opacity: 1,
    y: 0,
    filter: 'blur(0px)',
    transition: { duration: 0.3, ease: OVERLAY_SPRING_EASE },
  },
  exit: { opacity: 0, y: -8, filter: 'blur(4px)', transition: { duration: 0.16 } },
}

const iconVariants: Variants = {
  hidden: { opacity: 0, rotate: -45, scale: 0.74 },
  visible: {
    opacity: 1,
    rotate: 0,
    scale: 1,
    transition: { duration: 0.32, ease: OVERLAY_SPRING_EASE },
  },
  exit: {
    opacity: 0,
    rotate: 45,
    scale: 0.82,
    transition: { duration: 0.18, ease: 'easeIn' },
  },
}

interface ImportProgressOverlayProps {
  error: string | null

  /** The server's reason for a failure, kept in English and marked as such, shown before the error */
  errorReason?: string

  /** Words of the error set in bold, for the one condition a user must not read past */
  errorEmphasis?: string

  /** Replaces the title an ended import would otherwise have, for a flow that can say more about it */
  title?: string

  /** Set apart under the buttons of an ended import, for a step that matters only to someone leaving */
  note?: string
  onScreen: boolean
  returnFocusTo: HTMLElement | null
  returnFocusFallbackRef: RefObject<HTMLElement | null>
  onDone: () => void
  onReturnToImport: () => void

  /** Reports that the overlay has finished fading, which is when the page under it is reachable again */
  onClosed?: () => void

  /** Stops the import, offered only while there is still a request to give up on */
  onCancel?: () => void

  /** Runs a failed import again without re-uploading it, offered only when that could work */
  onRetry?: () => void

  /** Closes a successful overlay onto result details that remain on the import page */
  onReview?: () => void
  phase: ImportOverlayPhase

  /** The import's stages, listed while it runs */
  steps: ImportProgressStep[] | undefined
  summary: string

  /** What the finished import lost, drawn under the summary in the warning colour, since green says all is well */
  warning?: string
}

/**
 * Full-screen overlay shown while an import is running, and after it finishes, fails or is stopped
 *
 * The title and message read off the phase rather than a fixed set of copy, and while the import runs
 * the stage list underneath says what is in flight
 */
export function ImportProgressOverlay({
  error,
  errorReason,
  errorEmphasis,
  title: endedTitle,
  note,
  onScreen,
  returnFocusTo,
  returnFocusFallbackRef,
  onDone,
  onReturnToImport,
  onClosed,
  onCancel,
  onRetry,
  onReview,
  phase,
  steps,
  summary,
  warning,
}: ImportProgressOverlayProps) {
  const wording = useFlowWording()
  const token = useId()
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement>(null)

  useBodyScrollLock(onScreen)
  useDialogFocus(onScreen, panelRef, token, undefined, false, {
    opener: returnFocusTo,
    fallbackRef: returnFocusFallbackRef,
  })

  // The imports page already makes only its own content inert, so registering the inline overlay
  // must not make the app root inert along with the dialog itself
  useEffect(() => {
    if (!onScreen) return

    registerOpenModal(token, { blurPage: false, inertPage: false })
    return () => unregisterOpenModal(token)
  }, [onScreen, token])

  const open = phase !== 'idle'
  const complete = phase === 'success'
  const failed = phase === 'error'

  // An import the user stopped is not one that went wrong, so it is told apart from a failure
  // everywhere the two would otherwise read the same: the title, the icon and the message colour
  const stopped = phase === 'cancelled'
  const ended = failed || stopped

  // The stage list already says what is in flight, so the title doesn't repeat it
  const title =
    ended && endedTitle
      ? endedTitle
      : stopped
        ? `${wording.nounCapital} stopped`
        : failed
          ? `${wording.nounCapital} failed`
          : complete
            ? `${wording.nounCapital} complete`
            : wording.gerundCapital
  const message = ended
    ? (error ?? (stopped ? `${wording.nounCapital} stopped.` : `${wording.nounCapital} failed.`))
    : complete
      ? summary || `Your ${wording.noun} is complete.`
      : `Your ${wording.noun} is being added to your ledger, and nothing is saved until it finishes.`
  // A completion message wraps like any other, since cutting it short on a phone hides what was imported
  const messageStyle = {
    color: complete ? OVERLAY_SUCCESS : failed ? OVERLAY_ERROR : OVERLAY_MUTED_TEXT,
  }

  return (
    <AnimatePresence onExitComplete={onClosed}>
      {open && (
        // A closed overlay is still on screen for as long as it takes to fade, and its buttons go
        // on carrying the handlers from before it closed, so it stops taking pointer input at once.
        // Declared on both sides so the property has a value to return to, rather than leaving that
        // to how a value dropped from the target is treated
        <motion.div
          ref={panelRef}
          key="import-progress-overlay"
          className="fixed inset-0 flex overflow-y-auto overscroll-contain px-5 py-8 scroll-py-8"
          style={{ background: OVERLAY_BACKGROUND, color: OVERLAY_TEXT, zIndex: OVERLAY_Z_INDEX }}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, pointerEvents: 'auto' }}
          exit={{ opacity: 0, pointerEvents: 'none' }}
          transition={{ duration: 0.24, ease: 'easeOut' }}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
        >
          <h2 id={titleId} className="sr-only">
            {wording.nounCapital} progress
          </h2>
          <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
            {title}. {complete || ended ? '' : (steps?.find((step) => step.status === 'active')?.label ?? '')}{' '}
            {failed && errorReason && <span lang="en">{errorReason}</span>} {message}
            {complete && warning ? ` ${warning}.` : ''}
            {ended && note ? ` ${note}` : ''}
          </p>
          {/* Centred by auto margins rather than by the overlay, since a card taller than the screen,
              as at the largest text size, would otherwise be cut off above where the overlay scrolls to */}
          <motion.div
            className="relative m-auto flex w-full max-w-[30rem] flex-col items-center px-4 py-8 text-center"
            initial={{ scale: 0.985 }}
            animate={{ scale: 1 }}
            exit={{ scale: 0.985 }}
            transition={{ duration: 0.24, ease: OVERLAY_EASE }}
          >
            <motion.div
              className="mb-5 flex h-20 w-20 items-center justify-center"
              animate={{
                color: stopped
                  ? OVERLAY_MUTED_TEXT
                  : failed
                    ? OVERLAY_ERROR
                    : complete
                      ? OVERLAY_SUCCESS
                      : OVERLAY_ACCENT,
              }}
              initial={false}
              transition={{ duration: 0.26, ease: 'easeOut' }}
              aria-hidden
            >
              <AnimatePresence mode="wait" initial={false}>
                <motion.span
                  key={stopped ? 'cancelled' : failed ? 'error' : complete ? 'success' : 'importing'}
                  className="flex h-full w-full items-center justify-center"
                  variants={iconVariants}
                  initial="hidden"
                  animate="visible"
                  exit="exit"
                >
                  {stopped ? (
                    <CircleStop size={48} strokeWidth={1.9} />
                  ) : failed ? (
                    <AlertCircle size={48} strokeWidth={1.9} />
                  ) : complete ? (
                    <CheckCircle2 size={52} strokeWidth={1.85} />
                  ) : (
                    <LoaderCircle size={48} strokeWidth={1.9} className="animate-spin motion-reduce:animate-none" />
                  )}
                </motion.span>
              </AnimatePresence>
            </motion.div>

            <AnimatePresence mode="wait">
              <motion.div
                key={phase}
                className={`flex flex-col items-center ${failed && errorReason ? 'w-full max-w-sm' : ''} ${complete ? 'w-full max-w-sm sm:w-auto sm:max-w-none' : ''}`}
                variants={contentVariants}
                initial="hidden"
                animate="visible"
                exit="exit"
              >
                <motion.p className="text-xl font-semibold" variants={itemVariants}>
                  {title}
                </motion.p>
                {/* Balanced, so a summary or message one word over a line doesn't leave it alone below.
                    From the small breakpoint up, a completion summary runs on one line as wide as the screen
                    allows, past the card's own width, since its centre dots already part its counts. Below it,
                    each count takes a line of its own without its dot, so no line ends in a dot, and the column
                    keeps the phone's width so Done stays as wide as before */}
                <motion.p
                  className={`mt-3 max-w-sm text-balance text-sm leading-6 ${failed && errorReason ? 'w-full' : ''} ${complete ? 'sm:w-max sm:max-w-[calc(100vw-4.5rem)]' : ''}`}
                  style={messageStyle}
                  variants={itemVariants}
                >
                  {failed && errorReason && (
                    <span lang="en" className="block">
                      {errorReason}
                    </span>
                  )}
                  {complete && summary
                    ? // One copy of the text at every size, so it reads and matches whole: each count is a line of its
                      // own below the small breakpoint, where its dot hides, and inline from it up. The counts are joined
                      // with a no-break space before each dot, so the split takes any space, and keeps each dot
                      summary.split(/(\s·\s)/).map((piece, index) =>
                        index % 2 === 0 ? (
                          <span key={index} className="block sm:inline">
                            {piece}
                          </span>
                        ) : (
                          <span key={index} className="hidden sm:inline">
                            {piece}
                          </span>
                        ),
                      )
                    : renderEmphasis(message, failed ? errorEmphasis : undefined)}
                </motion.p>

                {complete && warning && (
                  <motion.p
                    className="mt-1 max-w-sm text-balance text-sm font-medium leading-6"
                    style={{ color: OVERLAY_WARNING }}
                    variants={itemVariants}
                  >
                    {warning}
                  </motion.p>
                )}

                {!complete && !ended && steps && steps.length > 0 && (
                  <motion.div className="mt-6 w-full" variants={itemVariants}>
                    <ImportProgressSteps steps={steps} />
                  </motion.div>
                )}

                {/* An import with no way out leaves this overlay up until the connection gives out,
                    so it is offered here for as long as there is a request to give up on, and goes
                    once that request has settled. Escape is deliberately not wired to it, since
                    stopping an import is not something to do by brushing a key */}
                {!complete && !ended && onCancel && (
                  <motion.div className="mt-8 flex w-full justify-center" variants={itemVariants}>
                    <button
                      type="button"
                      className={`app-secondary-button ${overlayButtonClass} sm:min-w-[8.5rem]`}
                      onClick={onCancel}
                    >
                      Stop {wording.noun}
                    </button>
                  </motion.div>
                )}

                {complete && (
                  <motion.div
                    className="mt-8 flex w-full flex-col gap-3 sm:flex-row sm:justify-center"
                    variants={itemVariants}
                  >
                    <button
                      type="button"
                      className={`app-primary-button ${overlayButtonClass} sm:min-w-[7rem]`}
                      onClick={onDone}
                    >
                      Done
                    </button>
                    {onReview && (
                      <button
                        type="button"
                        className={`app-secondary-button ${overlayButtonClass} sm:min-w-[10.5rem]`}
                        onClick={onReview}
                      >
                        Review skipped rows
                      </button>
                    )}
                  </motion.div>
                )}

                {ended && (
                  <motion.div
                    className="mt-8 flex w-full flex-col gap-3 sm:flex-row sm:justify-center"
                    variants={itemVariants}
                  >
                    {/* Offered only where the file is still staged and sending it again could
                        land, so a refusal of the file itself does not invite a pointless repeat */}
                    {onRetry && (
                      <button
                        type="button"
                        className={`app-primary-button ${overlayButtonClass} sm:min-w-[7rem]`}
                        onClick={onRetry}
                      >
                        Try again
                      </button>
                    )}
                    <button
                      type="button"
                      className={`app-secondary-button ${overlayButtonClass} sm:min-w-[8.5rem]`}
                      onClick={onReturnToImport}
                    >
                      Back to {wording.noun}
                    </button>
                  </motion.div>
                )}

                {ended && note && (
                  <motion.p
                    className="mt-5 max-w-sm text-balance text-xs leading-5"
                    style={{ color: OVERLAY_MUTED_TEXT }}
                    variants={itemVariants}
                  >
                    {note}
                  </motion.p>
                )}
              </motion.div>
            </AnimatePresence>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/**
 * Lists the stages of a multi-stage import as an observation wheel, with the
 * one in progress at full strength in the top seat
 *
 * A stage that has just landed is struck off where it stands, then fades away
 * in place as the queued stage below moves up into the seat it left, so a
 * handover reads as the wheel turning a single position
 *
 * The caller decides how long a struck-off stage stays by holding it in the
 * list, and drops it to send it on its way
 *
 * The stages read colour off the overlay palette constants rather than the
 * app text variables directly, since those constants already resolve to the
 * matching theme variables and carry the accent used for a landed stage
 */
function ImportProgressSteps({ steps }: { steps: ImportProgressStep[] }) {
  const shouldReduceMotion = useReducedMotion()
  const stepMotion = shouldReduceMotion
    ? {
        initial: { opacity: 0 },
        animate: { opacity: 1 },
        exit: { opacity: 0 },
        transition: { duration: 0.12 },
      }
    : {
        initial: { opacity: 0, y: 8, filter: 'blur(3px)' },
        animate: { opacity: 1, y: 0, filter: 'blur(0px)' },
        exit: { opacity: 0 },
        transition: { duration: STEP_TRAVEL_DURATION, ease: OVERLAY_EASE },
      }

  return (
    <ul className="flex flex-col items-center gap-1.5 text-sm leading-6">
      {/* popLayout takes the leaving stage out of the flow at once, so the stage below travels up as it fades rather than after */}
      <AnimatePresence initial={false} mode="popLayout">
        {steps.map((step) => (
          <motion.li
            key={step.id}
            className="flex items-center justify-center"
            layout={shouldReduceMotion ? false : 'position'}
            aria-current={step.status === 'active' ? 'step' : undefined}
            initial={stepMotion.initial}
            animate={{ ...stepMotion.animate, color: STEP_STATUS_COLOUR[step.status] }}
            exit={stepMotion.exit}
            transition={stepMotion.transition}
          >
            <span className="flex items-center">
              <span className="relative">
                {step.label}
                {step.status === 'done' && (
                  <motion.span
                    className="pointer-events-none absolute inset-x-0 top-1/2 h-px origin-left"
                    style={{ background: 'currentColor' }}
                    initial={{ scaleX: shouldReduceMotion ? 1 : 0 }}
                    animate={{ scaleX: 1 }}
                    transition={{ duration: shouldReduceMotion ? 0 : STEP_STRIKE_DURATION, ease: OVERLAY_EASE }}
                    aria-hidden
                  />
                )}
              </span>
              {step.status !== 'queued' && <ImportProgressStepEllipsis running={step.status === 'active'} />}
            </span>
          </motion.li>
        ))}
      </AnimatePresence>
    </ul>
  )
}

interface ImportProgressStepEllipsisProps {
  /** Whether the trailed stage is still in progress, versus already struck off */
  running: boolean
}

/**
 * Trails the active or just-struck stage with three dots that hop in sequence
 *
 * The dots stay through the strike so the handover keeps its rhythm instead of
 * cutting out, then come to rest once the stage lands, and ride out with the
 * stage when it leaves the list, while a queued stage never carries them. They
 * carry no status of their own, so they stay out of the accessibility tree and
 * the label alone is announced
 */
function ImportProgressStepEllipsis({ running }: ImportProgressStepEllipsisProps) {
  const shouldReduceMotion = useReducedMotion()

  return (
    <span className="ml-1.5 flex items-center gap-1 self-end pb-[5px]" aria-hidden>
      {STEP_DOT_SEATS.map((seat) => (
        // The stage list mounts each stage with entrance animations suppressed
        // (AnimatePresence initial={false}), which would swallow a Motion-driven
        // repeating animation, so the hop runs in CSS instead, the same way the
        // spinner does
        <span
          key={seat}
          className="h-[2px] w-[2px] rounded-full"
          style={{
            background: 'currentColor',
            ...(shouldReduceMotion || !running
              ? {}
              : {
                  animation: `import-stage-dot-hop ${STEP_DOT_CYCLE_SECONDS}s ease-in-out infinite`,
                  animationDelay: `${seat * STEP_DOT_STAGGER_SECONDS}s`,
                }),
          }}
        />
      ))}
    </span>
  )
}

/**
 * Sets the first appearance of a phrase in bold, leaving the text as it is when the phrase isn't in it
 */
function renderEmphasis(text: string, phrase: string | undefined) {
  const start = phrase ? text.indexOf(phrase) : -1
  if (!phrase || start < 0) return text

  return (
    <>
      {text.slice(0, start)}
      <strong className="font-semibold">{phrase}</strong>
      {text.slice(start + phrase.length)}
    </>
  )
}
