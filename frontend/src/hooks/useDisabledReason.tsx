import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { useReducedMotion } from 'motion/react'
import CursorTooltipPortal from '@/components/charts/CursorTooltipPortal'
import { useCursorTooltip } from '@/hooks/useCursorTooltip'
import { getClippingBoxes, getReasonAnchor, getReasonBounds, isBoxInView } from '@/utils/disabledReasonAnchor'

type ReasonEvent = MouseEvent<HTMLElement>

/**
 * What a control that is unavailable for a reason takes in place of the native `disabled` attribute
 *
 * `aria-disabled` keeps the control reachable, so the mouse, the keyboard and a touch all find the
 * reason, and the description names it for a screen reader. The handlers are for the control's own
 * element and are composed with any it already has
 */
export type DisabledReasonControlProps = {
  'aria-disabled'?: true
  'aria-describedby'?: string
  onMouseEnter?: (event: ReasonEvent) => void
  onMouseMove?: (event: ReasonEvent) => void
  onMouseLeave?: () => void
  onFocus?: (event: FocusEvent<HTMLElement>) => void
  onBlur?: () => void
}

const TOOLTIP_X_PROPERTY = '--disabled-reason-tooltip-x'
const TOOLTIP_Y_PROPERTY = '--disabled-reason-tooltip-y'

/** The tooltip draws no motion when reduced, so it appears where the pointer entered and stays there */
const REDUCED_MOTION_STYLE = { transition: 'none', willChange: 'auto' } as const

function getReasonKey(reason: string) {
  return reason
}
/**
 * Explains why a control is unavailable, in a tooltip that follows the cursor over the control as the
 * chart tooltips do. With no cursor, on keyboard focus or a tap, it sits beside the control, below it or
 * above when there is no room, as `IconTooltip` does
 *
 * Pass `besideControl` for a control among others the reason must not cover, such as an item of a menu.
 * The reason then sits beside the control, level with it, on its left while there is room and on its right
 * otherwise, in the one place for a pointer, the keyboard and a tap. With no room at either side it is placed
 * as `hangFromControl` and `keepClearOf` place it
 *
 * Pass `hangFromControl` for a control beside text the reason must not cover, such as a card's title. The
 * reason then hangs from the control's edge under the pointer as well, instead of following the cursor
 * above it
 *
 * Pass `preferAbove` for a reason that names a control below the one it explains, such as a tickbox to untick.
 * The reason then rises above while there is room, so it never covers the control it names
 *
 * A click, Enter or keyboard focus that follows a hover leaves a reason already showing where it is, so it
 * never slides across the control
 *
 * Pass `shownById` when the page already prints the reason in an element with that id. The control is
 * then described by that element, and no hidden copy is added for a screen reader to read twice.
 *
 * Give the control `controlProps` and no `disabled` attribute, route its click through
 * `handleBlockedClick` while `isUnavailable`, and draw `tooltip` beside it. The reason shows under the
 * cursor, on keyboard focus and on a tap, where it stays until the next tap elsewhere. Escape puts it
 * away, and so does a dialogue opening. A scroll puts it away too, except that a focused control in view
 * keeps it, moved along with the control. A control with no reason is left as it is, so a control held off
 * only while its own request runs keeps the native `disabled` and shows nothing
 */
export function useDisabledReason(
  reason: string | null | undefined,
  shownById?: string,
  keepClearOf?: RefObject<HTMLElement | null>,
  hangFromControl = false,
  besideControl = false,
  preferAbove = false,
) {
  return useControlTooltip(reason, { shownById, keepClearOf, hangFromControl, besideControl, preferAbove })
}

/** A disabled reason as `useDisabledReason` gives it, for controls sharing one reason and its tooltip */
export type DisabledReason = ReturnType<typeof useDisabledReason>

/**
 * Explains what a control does, in the tooltip a disabled control's reason uses, for a control that is
 * available
 *
 * It shows under a mouse pointer and on keyboard focus, never on a touch, where a hover is only the
 * echo of a tap. It never marks the control `aria-disabled` or blocks its click, and the tooltip lets
 * every pointer through, so a press always reaches the control. Give the control `controlProps` and
 * draw `tooltip` beside it. The control's name stays on its own `aria-label` or text
 *
 * A hint that differs from the control's `name` is also its accessible description, as the native `title` it
 * replaces was, since the tooltip itself is hidden from assistive technology. A hint the name already
 * says, in whole or as a part of it, adds no second reading
 *
 * Pass no hint while the control shows a disabled reason of its own, so the two never stack
 */
export function useControlHint(hint: string | null | undefined, name?: string) {
  // A hint the name already says, such as "Save" on "Save Groceries", adds nothing to read out
  const repeatsName = Boolean(hint && name?.toLowerCase().includes(hint.toLowerCase()))
  const { controlProps, tooltip } = useControlTooltip(hint, { advisory: true, isDescription: !repeatsName })
  return { controlProps, tooltip }
}

/**
 * The box a control's reason sits beside on keyboard focus. That is the control's own box, or the
 * ancestor named by its `data-reason-beside` selector for a control that is only part of what it stands
 * for. A transaction row's title, for one, places its reason beside the whole row
 */
function placeBesideOf(control: HTMLElement): HTMLElement {
  const selector = control.dataset.reasonBeside
  return (selector && control.closest<HTMLElement>(selector)) || control
}

type ControlTooltipOptions = {
  shownById?: string
  keepClearOf?: RefObject<HTMLElement | null>

  // Hangs the reason from the control's edge under the pointer too, so it never covers text beside the control
  hangFromControl?: boolean

  // Sits the reason beside the control, level with it, wherever it is shown from
  besideControl?: boolean

  // Rises above the control and the box kept clear while there is room, falling below only where there is none
  preferAbove?: boolean

  // The text only explains a control that works, so the control stays enabled, a click is never held
  // back, and a pointer that can't hover shows nothing
  advisory?: boolean

  // Whether an advisory text is also read out as the control's description
  isDescription?: boolean
}

function useControlTooltip(
  reason: string | null | undefined,
  {
    shownById,
    keepClearOf,
    hangFromControl = false,
    besideControl = false,
    preferAbove = false,
    advisory = false,
    isDescription = !advisory,
  }: ControlTooltipOptions,
) {
  const activeReason = reason || null
  const ownDescriptionId = useId()
  // A reason already printed on the page is described by that line, not read a second time
  const descriptionId = shownById ?? ownDescriptionId
  const prefersReducedMotion = useReducedMotion()
  const originRef = useRef<HTMLElement | null>(null)
  // The control that showed the reason. It is the origin itself unless the control places its reason
  // beside a box around it (`placeBesideOf`)
  const controlRef = useRef<HTMLElement | null>(null)
  const [isPinned, setIsPinned] = useState(false)
  // Whether the reason was last placed from the control's edge, as for keyboard focus or a tap, in place of
  // from a pointer over it. Only then is it drawn clear of the control's own box, beside it
  const placedBesideRef = useRef(false)
  // Another box the reason must not cover, such as a line printed above the control. The reason then
  // hangs clear of the control and that box together, whether it was placed from the pointer or from
  // the control's edge. The box widens the control's only upward or downward, so the reason stays
  // level with the control
  const keepClearOfRef = useRef(keepClearOf)
  useEffect(() => {
    keepClearOfRef.current = keepClearOf
  }, [keepClearOf])
  const getKeepClear = useCallback(() => {
    const control = originRef.current?.getBoundingClientRect()
    const other = keepClearOfRef.current?.current?.getBoundingClientRect()
    if (control && other) {
      const top = Math.min(control.top, other.top)
      return new DOMRect(control.left, top, control.width, Math.max(control.bottom, other.bottom) - top)
    }
    return placedBesideRef.current ? control : undefined
  }, [])
  const getBesideOf = useCallback(
    () => (besideControl ? originRef.current?.getBoundingClientRect() : undefined),
    [besideControl],
  )
  const getBounds = useCallback(() => getReasonBounds(originRef.current), [])
  const {
    tooltipRef,
    tooltipItem,
    tooltipVisible,
    updateTooltipPosition,
    showTooltip,
    replaceTooltipItem,
    hideTooltip,
    handleTooltipTransitionEnd,
  } = useCursorTooltip<string>({
    originRef,
    xProperty: TOOLTIP_X_PROPERTY,
    yProperty: TOOLTIP_Y_PROPERTY,
    getItemKey: getReasonKey,
    getBounds,
    getKeepClear,
    getBesideOf,
    // A hint rises above its control and falls below only where there is no room above
    preferAbove: advisory || preferAbove,
  })

  function dismiss() {
    setIsPinned(false)
    hideTooltip()
  }

  function reveal(
    element: HTMLElement,
    pointer: { clientX: number; clientY: number },
    beside = false,
    control = element,
  ) {
    originRef.current = element
    controlRef.current = control
    placedBesideRef.current = beside
    showTooltip(activeReason, pointer)
  }

  function revealBeside(element: HTMLElement, control = element) {
    reveal(element, getReasonAnchor(element.getBoundingClientRect()), true, control)
  }

  // Put away when the control stops being unavailable, so a reason from before never shows again
  const [seenReason, setSeenReason] = useState(activeReason)
  if (seenReason !== activeReason) {
    setSeenReason(activeReason)
    if (!activeReason) {
      setIsPinned(false)
      hideTooltip()
    }
  }

  // A reason held by a tap is held only while it shows. One put away by anything else, such as a dialogue
  // opening, must not leave the next hover holding it on screen
  if (isPinned && !tooltipVisible) setIsPinned(false)

  // A reason that changes to another while it shows, such as a form moving on to its next unmet rule,
  // is read afresh, so the tooltip never states a reason that no longer holds
  useEffect(() => {
    if (tooltipVisible && activeReason) replaceTooltipItem(activeReason)
  }, [activeReason, replaceTooltipItem, tooltipVisible])

  // While it shows, a press anywhere else puts it away, and a scroll moves the control from under it
  useEffect(() => {
    if (!tooltipVisible) return undefined

    const handlePointerDown = (event: PointerEvent) => {
      if (originRef.current?.contains(event.target as Node)) return
      setIsPinned(false)
      hideTooltip()
    }
    const handleScroll = () => {
      const origin = originRef.current
      // A focused control keeps its reason beside it while it is in view. Scrolled out of view, the reason
      // would float over whatever the surface shows in its place
      if (
        origin &&
        document.activeElement === controlRef.current &&
        isBoxInView(origin.getBoundingClientRect(), getClippingBoxes(origin))
      ) {
        updateTooltipPosition(...anchorPoint(origin))
        return
      }
      setIsPinned(false)
      hideTooltip()
    }

    // Escape puts away a tooltip shown by hover as well as one shown by focus. Only the tooltip goes,
    // not the dialog the control sits in, so it is caught before the dialog sees it
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // A hint is only help, so Escape puts it away and still reaches the dialog
      if (!advisory) event.stopPropagation()
      setIsPinned(false)
      hideTooltip()
    }

    document.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown, { capture: true })
    window.addEventListener('scroll', handleScroll, { capture: true, passive: true })
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown, { capture: true })
      window.removeEventListener('scroll', handleScroll, { capture: true })
    }
  }, [advisory, hideTooltip, tooltipVisible, updateTooltipPosition])

  /**
   * Stops the click of an unavailable control reaching its action, and shows the reason to someone who
   * can't hover: a touch, or a key press on the focused control
   */
  function handleBlockedClick(event: ReasonEvent) {
    event.preventDefault()
    event.stopPropagation()
    const canHover = window.matchMedia('(hover: hover)').matches
    const byKeyboard = event.detail === 0
    if (canHover && !byKeyboard) return

    // A reason already showing, from a hover or from focus, stays where it is. Placed again from the
    // control's edge it would glide across the control to get there. A touch has no hover to keep, since
    // the reason it shows first is only the echo of the tap, so the tap places it beside the control
    if (!(canHover && tooltipVisible))
      reveal(event.currentTarget, getReasonAnchor(event.currentTarget.getBoundingClientRect()), true)
    setIsPinned(true)
  }

  const controlProps: DisabledReasonControlProps = activeReason
    ? {
        ...(advisory ? null : { 'aria-disabled': true }),
        ...(isDescription ? { 'aria-describedby': descriptionId } : null),
        onMouseEnter: (event) => {
          if (!advisory) {
            if (hangFromControl) revealBeside(event.currentTarget)
            else reveal(event.currentTarget, event)
          }
          // A touch only echoes its tap as a hover, and a hint must not appear under the finger
          else if (window.matchMedia('(hover: hover)').matches) revealBeside(event.currentTarget)
        },
        // A tooltip that hangs from its control stays put, so a moving pointer has nothing to follow
        onMouseMove:
          advisory || hangFromControl
            ? undefined
            : (event) => {
                if (prefersReducedMotion && tooltipVisible) return
                reveal(event.currentTarget, event)
              },
        onMouseLeave: () => {
          if (!isPinned) hideTooltip()
        },
        onFocus: (event) => {
          const control = event.currentTarget
          if (!control.matches(':focus-visible')) return
          // A reason already showing from a hover stays where it is, rather than gliding across the
          // control to hang from its edge. One shown for another control sharing it moves to this one
          if (tooltipVisible && originRef.current?.contains(control)) {
            controlRef.current = control
            return
          }
          revealBeside(placeBesideOf(control), control)
        },
        onBlur: dismiss,
      }
    : {}

  const tooltip: ReactNode = activeReason && (
    <>
      {/* Hidden, not `sr-only`: a screen reader still reads a hidden element named by `aria-describedby`,
          and an absolutely positioned one would escape a scrolling table's clip and widen the page */}
      {!shownById && isDescription && (
        <span id={descriptionId} hidden>
          {activeReason}
        </span>
      )}
      <CursorTooltipPortal
        ref={tooltipRef}
        testId={advisory ? 'control-hint-tooltip' : 'disabled-reason-tooltip'}
        className="w-max"
        glidesThroughHide={false}
        onTransitionEnd={handleTooltipTransitionEnd}
        style={{
          ...(prefersReducedMotion ? REDUCED_MOTION_STYLE : null),
          opacity: tooltipVisible ? 1 : 0,
          transform: `translate3d(var(${TOOLTIP_X_PROPERTY}, 0px), var(${TOOLTIP_Y_PROPERTY}, 0px), 0)`,
        }}
      >
        {tooltipItem && (
          <span aria-hidden className="block max-w-72 text-left text-pretty" style={{ color: 'var(--app-text)' }}>
            {tooltipItem}
          </span>
        )}
      </CursorTooltipPortal>
    </>
  )

  return {
    isUnavailable: activeReason !== null,
    descriptionId,
    controlProps,
    handleBlockedClick,
    tooltip,
  }
}

function anchorPoint(element: HTMLElement): [number, number] {
  const { clientX, clientY } = getReasonAnchor(element.getBoundingClientRect())
  return [clientX, clientY]
}
