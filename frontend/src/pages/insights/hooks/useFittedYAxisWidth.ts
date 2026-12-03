import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'

/** Marks the axis labels the width is measured from */
export const Y_AXIS_LABEL_CLASS_NAME = 'insights-y-axis-label'

// Recharts draws each label this far left of the axis line, tick length plus margin, even with the
// tick lines hidden, so the axis has to be this much wider than its widest label
export const Y_AXIS_TICK_SIZE_PX = 6
export const Y_AXIS_TICK_MARGIN_PX = 2

// Keeps the plot from shifting between charts whose labels are all short, such as $0 and $1,000
const MIN_Y_AXIS_WIDTH_PX = 52

/**
 * Sizes the Y axis from the width its labels are actually drawn at. The ticks come from Recharts, which
 * rounds the range outward to even numbers, so a label can be longer than any amount in the data and
 * only the drawn labels say how wide they are
 */
export function useFittedYAxisWidth(containerRef: RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(MIN_Y_AXIS_WIDTH_PX)
  // The width last set, which outlives an effect re-run so a re-measure is compared with what is held
  const fittedWidth = useRef(MIN_Y_AXIS_WIDTH_PX)
  // The labels the held width was measured from. Firefox measures a label a fraction of a pixel wider
  // or narrower depending on where it is drawn. A new width moves the labels without changing them, so
  // measuring them again can round to the other width and move them back, and the chart then redraws
  // until React gives up
  const fittedLabels = useRef<string | null>(null)

  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return undefined
    const containerElement = container

    /**
     * Fits the axis to its widest label, leaving it as it is while no label is drawn
     */
    function measure(paintAtOnce = true) {
      const labels = [...containerElement.querySelectorAll(`.${Y_AXIS_LABEL_CLASS_NAME}`)]
      const labelText = labels.map((label) => label.textContent).join('\n')
      if (labelText === fittedLabels.current) return
      let widest = 0
      labels.forEach((label) => {
        widest = Math.max(widest, label.getBoundingClientRect().width)
      })
      if (widest <= 0) return
      fittedLabels.current = labelText

      const nextWidth = Math.max(MIN_Y_AXIS_WIDTH_PX, Math.ceil(widest) + Y_AXIS_TICK_SIZE_PX + Y_AXIS_TICK_MARGIN_PX)
      if (nextWidth === fittedWidth.current) return
      fittedWidth.current = nextWidth
      // Rendered before the browser paints, since a frame drawn with the old width clips the labels
      // and moves the bars. The first measure runs inside an effect, which renders after it anyway.
      // The render draws the same labels, and those return above, so it cannot set off another
      if (paintAtOnce) flushSync(() => setWidth(nextWidth))
      else setWidth(nextWidth)
    }

    /**
     * Whether a change touched the chart's drawing, as opposed to the tooltip beside it
     */
    function touchesChart(mutation: MutationRecord) {
      const element = (node: Node) => (node instanceof Element ? node : node.parentElement)
      return (
        element(mutation.target)?.closest('svg') != null ||
        [...mutation.addedNodes].some(
          (node) => node instanceof Element && (node.closest('svg') || node.querySelector('svg')),
        )
      )
    }

    measure(false)
    const remeasure = () => measure()
    // Recharts draws its labels after the container has been sized, which no resize reports, and
    // draws them again whenever the amounts change, so the drawing itself is watched
    const mutationObserver = new MutationObserver((mutations) => {
      if (mutations.some(touchesChart)) remeasure()
    })
    mutationObserver.observe(containerElement, { childList: true, subtree: true, characterData: true })
    // A taller chart draws more ticks
    const resizeObserver = new ResizeObserver(remeasure)
    resizeObserver.observe(containerElement)
    // The labels are measured in the loaded font. It may arrive before or after they are drawn, and it
    // changes their width without changing what they say
    const remeasureInLoadedFont = () => {
      fittedLabels.current = null
      measure()
    }
    document.fonts?.addEventListener('loadingdone', remeasureInLoadedFont)
    let cancelled = false
    void document.fonts?.ready.then(() => {
      if (!cancelled) remeasureInLoadedFont()
    })

    return () => {
      cancelled = true
      mutationObserver.disconnect()
      resizeObserver.disconnect()
      document.fonts?.removeEventListener('loadingdone', remeasureInLoadedFont)
    }
  }, [containerRef])

  return width
}
