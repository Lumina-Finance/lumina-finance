/** The room the app leaves between an icon's drawing and the text beside it */
const ICON_TEXT_GAP_PX = 8

// What an icon draws is smaller than its box, by a different amount for each icon, so the same gap between
// boxes leaves the drawings a different distance from the text. An icon's drawing is measured once, in the
// units of its own view box, and kept for every icon with the same shapes
const drawingBoxes = new Map<string, DOMRect>()

// How far the middle of a font's capitals sits below the top of a run of its text, in pixels, for each font
const capitalsBelowRunTops = new Map<string, number>()

// A font that arrives after the first fit has capitals of its own height, and the family named in the styles
// is the same before and after. Forgotten as fonts arrive, ahead of the fits that answer the same event
if (typeof document !== 'undefined') {
  document.fonts?.addEventListener('loadingdone', () => capitalsBelowRunTops.clear())
}

// The nudge each icon has been given, so the next fit starts from where the icon is drawn
const appliedLifts = new WeakMap<Element, number>()

/** The shapes of an svg, as a box in its view box's units, measured on a copy so a hidden icon measures too */
function measureDrawingBox(svg: SVGSVGElement): DOMRect {
  const key = svg.innerHTML
  const known = drawingBoxes.get(key)
  if (known) return known

  const copy = svg.cloneNode(true) as SVGSVGElement
  // The class could spin or hide the copy, and none of it changes what the shapes cover
  copy.removeAttribute('class')
  copy.removeAttribute('style')
  const host = document.createElement('div')
  host.style.cssText = 'position: absolute; visibility: hidden; width: 0; height: 0; overflow: hidden'
  host.append(copy)
  document.body.append(host)
  const box = copy.getBBox()
  host.remove()
  drawingBoxes.set(key, box)
  return box
}

/** How far the drawing of an icon stops inside each edge of its box, stroke included, in pixels */
function measureInsets(icon: SVGSVGElement | HTMLImageElement): {
  top: number
  right: number
  bottom: number
  left: number
} {
  if (icon instanceof HTMLImageElement) return { top: 0, right: 0, bottom: 0, left: 0 }

  const box = measureDrawingBox(icon)
  const viewBox = icon.viewBox.baseVal
  const size = parseFloat(getComputedStyle(icon).width)
  const scale = size / viewBox.width
  const halfStroke = parseFloat(getComputedStyle(icon).strokeWidth) / 2
  return {
    top: (box.y - viewBox.y - halfStroke) * scale,
    right: (viewBox.x + viewBox.width - box.x - box.width - halfStroke) * scale,
    bottom: (viewBox.y + viewBox.height - box.y - box.height - halfStroke) * scale,
    left: (box.x - viewBox.x - halfStroke) * scale,
  }
}

/** The first run of text in a container, outside the icon, that is drawn */
function findDrawnText(container: Element, icon: Element): Text | null {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      /\S/.test(node.textContent ?? '') && !icon.contains(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
  })
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const range = document.createRange()
    range.selectNodeContents(node)
    if (range.getBoundingClientRect().width > 0) return node as Text
  }
  return null
}

/**
 * How far the middle of the capitals sits below the top of a run of text in the font of `element`, found by
 * setting the same font beside a block as tall as its capitals. A canvas measures glyphs in whole pixels, too
 * coarse for this. A browser that does not know the `cap` unit gives a block with no height, and the answer is
 * null, so the icon keeps the middle of its box
 */
function measureCapitalsBelowRunTop(element: Element): number | null {
  const style = getComputedStyle(element)
  const font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(' ')
  const known = capitalsBelowRunTops.get(font)
  if (known !== undefined) return known

  const probe = document.createElement('div')
  probe.style.cssText = 'position: absolute; visibility: hidden; white-space: nowrap'
  probe.style.fontStyle = style.fontStyle
  probe.style.fontWeight = style.fontWeight
  probe.style.fontSize = style.fontSize
  probe.style.fontFamily = style.fontFamily
  const run = document.createElement('span')
  run.textContent = 'H'
  const capitals = document.createElement('span')
  capitals.style.cssText = 'display: inline-block; height: 1cap'
  probe.append(run, capitals)
  document.body.append(probe)
  const capitalsBox = capitals.getBoundingClientRect()
  const result =
    capitalsBox.height > 0 ? capitalsBox.top + capitalsBox.height / 2 - run.getBoundingClientRect().top : null
  probe.remove()
  if (result !== null) capitalsBelowRunTops.set(font, result)
  return result
}

/**
 * Sets the gap between an icon's drawing and the text beside it, and lifts or lowers the icon until the
 * drawing's middle is the capitals' middle
 */
export function fitIconToText(container: HTMLElement): void {
  const icon = container.firstElementChild
  if (!(icon instanceof SVGSVGElement || icon instanceof HTMLImageElement)) return

  // With the word hidden, as on a phone, the icon stands alone and keeps the middle of its box
  const text = findDrawnText(container, icon)
  if (!text) {
    container.style.columnGap = ''
    icon.style.translate = ''
    appliedLifts.delete(icon)
    return
  }

  // A parent that scales while it opens, such as a menu growing out of its corner, scales every measure
  // taken from the screen. Dividing by that scale gives the pixels the styles are written in. The
  // container gives it, since the icon itself may be turning and a turning box measures larger
  const containerBox = container.getBoundingClientRect()
  const containerWidth = parseFloat(getComputedStyle(container).width)
  const scale = containerWidth > 0 ? containerBox.width / containerWidth : 1
  const insets = measureInsets(icon)
  const range = document.createRange()
  range.selectNodeContents(text)

  // The icon is the container's first child, so its box starts at the container's edge and is as wide as
  // its styles say, whatever its turn. The gap is measured from its drawing to the first letter, as the
  // text can sit away from its own box, such as a word centred in a width kept for a longer one
  const iconRight = containerBox.left + parseFloat(getComputedStyle(icon).width) * scale
  const drawnGap = range.getBoundingClientRect().left - (iconRight - insets.right * scale)
  const currentGap = parseFloat(getComputedStyle(container).columnGap) || 0
  const columnGap = Math.round(Math.max(0, currentGap + ICON_TEXT_GAP_PX - drawnGap / scale) * 100) / 100
  // Layout holds lengths in 64ths of a pixel, so a gap within a few hundredths is already the one asked
  // for, and writing it again would only set the resize observer going once more
  if (Math.abs(columnGap - currentGap) > 0.05) container.style.columnGap = `${columnGap}px`

  // The icon is centred in the container, then moved by its lift
  const capitalsBelowRunTop = measureCapitalsBelowRunTop(text.parentElement!)
  if (capitalsBelowRunTop === null) return
  const capitalsMiddle = range.getBoundingClientRect().top + capitalsBelowRunTop * scale
  const applied = appliedLifts.get(icon) ?? 0
  const drawingMiddle =
    containerBox.top + containerBox.height / 2 + applied * scale + ((insets.top - insets.bottom) * scale) / 2
  const lift = applied + (capitalsMiddle - drawingMiddle) / scale
  // Rounded to a hundredth of a pixel, so a fit that changes nothing writes nothing and the resize it
  // answers does not start another
  const rounded = Math.round(lift * 100) / 100
  if (rounded === (appliedLifts.get(icon) ?? 0)) return
  appliedLifts.set(icon, rounded)
  icon.style.translate = `0 ${rounded}px`
}

/**
 * Fits every icon label inside `root` now. A width that eases to new content reads that content's width in
 * a layout effect that runs ahead of the labels' own, so without this the ease would aim at a width with no
 * gap in it and the button would grow by the gap when the ease ended
 */
export function fitIconLabelsWithin(root: Element): void {
  for (const container of root.querySelectorAll<HTMLElement>('[data-icon-label]')) fitIconToText(container)
}
