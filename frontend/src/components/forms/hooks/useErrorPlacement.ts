import { useLayoutEffect, useRef, useState } from 'react'
import { FIELD_ERROR_TEXT_CLASS_NAME } from '@/components/forms/fieldErrorText'

/** Room for the browser rounding widths that add up to exactly the row's */
const ROUNDING_PX = 0.01

type Placement = 'beside' | 'under'

/**
 * Reads the width an element takes on one line when nothing beside it squeezes it, in layout pixels, so
 * a dialogue still scaling open reads the same as one at rest
 */
function measureOneLineWidth(element: HTMLElement): number {
  const { width, flexShrink, whiteSpace } = element.style
  Object.assign(element.style, { width: 'max-content', flexShrink: '0', whiteSpace: 'nowrap' })
  const measured = parseFloat(getComputedStyle(element).width)
  Object.assign(element.style, { width, flexShrink, whiteSpace })
  return measured
}

/**
 * Reads the width a message takes on one line, from a hidden copy that is gone again before the browser paints
 */
function measureMessageWidth(row: HTMLElement, message: string): number {
  const copy = document.createElement('span')
  copy.className = FIELD_ERROR_TEXT_CLASS_NAME
  copy.textContent = message
  copy.setAttribute('aria-hidden', 'true')
  Object.assign(copy.style, { position: 'absolute', visibility: 'hidden', width: 'max-content', whiteSpace: 'nowrap' })
  row.append(copy)
  const width = parseFloat(getComputedStyle(copy).width)
  copy.remove()
  return width
}

/**
 * Decides whether a field's error fits on one line beside its label, whose box is the row's first child, or
 * goes under the field. The row is measured again whenever it or the label changes width
 *
 * @returns The row's ref, where the error goes, null until a new error has been measured, and a key for the
 * places it is drawn in. The key changes once, when an error there from the start is first measured, so that
 * error is drawn at rest in its place rather than moving there
 */
export function useErrorPlacement(error: string | false | null | undefined) {
  const message = error || null
  const rowRef = useRef<HTMLDivElement>(null)
  const [measured, setMeasured] = useState<{ message: string | null; placement: Placement; isFirst: boolean }>({
    message,
    placement: 'beside',
    isFirst: message !== null,
  })

  useLayoutEffect(() => {
    const row = rowRef.current
    const label = row?.firstElementChild
    if (!row || !(label instanceof HTMLElement) || !message) return undefined

    let cancelled = false
    const measure = () => {
      if (cancelled) return
      const rowWidth = parseFloat(getComputedStyle(row).width)
      // A row that is not laid out, such as one in a closed section, decides nothing until it has a width
      if (!(rowWidth > 0)) return
      const gap = parseFloat(getComputedStyle(row).columnGap) || 0
      const needed = measureOneLineWidth(label) + gap + measureMessageWidth(row, message)
      const placement = needed > rowWidth + ROUNDING_PX ? 'under' : 'beside'
      setMeasured((last) =>
        last.message === message && last.placement === placement && !last.isFirst
          ? last
          : { message, placement, isFirst: false },
      )
    }

    measure()
    // The font the message is measured in may arrive after it is drawn
    void document.fonts.ready.then(measure)
    const observer = new ResizeObserver(measure)
    observer.observe(row)
    observer.observe(label)
    return () => {
      cancelled = true
      observer.disconnect()
      // The row may change width before the same error comes back, so it is measured afresh
      setMeasured((last) => ({ ...last, message: null }))
    }
  }, [message])

  return {
    rowRef,
    placement: measured.message === message ? measured.placement : null,
    placementKey: measured.isFirst ? 'first' : 'measured',
  }
}
