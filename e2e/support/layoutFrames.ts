/**
 * Watching where elements stand and how visible they are, one frame at a time, while a window's layout changes,
 * so a field that snaps in or out shows as a change with no frame between its two states
 */

import type { Locator, Page } from '@playwright/test'

import { nextFrame } from './app'

/** One element on one frame */
export interface ProbeFrame {
  /** Its opacity as a viewer sees it, through every layer it sits in */
  opacity: number
  x: number
  y: number
  width: number
  height: number

  /** Its laid-out height. A transform such as a dialogue scaling in as it opens leaves it alone */
  layoutHeight: number

  /** Its laid-out distance from the top of the page, left alone by transforms in the same way */
  layoutTop: number

  /** The right edge of what a viewer sees of it, once every box around it that clips has cut it */
  visibleRight: number

  /** The bottom edge of what a viewer sees of it, cut the same way */
  visibleBottom: number
}

/** Every probed element on one frame, null for one not on the page */
export interface LayoutFrame {
  time: number
  probes: Record<string, ProbeFrame | null>
}

/** Finds an element by a selector, and by words in its text when they are given, for a control known by its words */
export type ProbeTarget = string | { selector: string; text: string }

/**
 * Marks an element so the recorder still finds it while it leaves, and returns the selector that finds it
 */
export async function probe(target: Locator, name: string): Promise<string> {
  await target.evaluate((element, value) => element.setAttribute('data-probe', value), name)
  return `[data-probe="${name}"]`
}

/**
 * Records each element the targets find on every frame until `stopLayoutFrames` is called. A target that finds
 * nothing records null, so an element that arrives or leaves shows when it does
 */
/**
 * Runs every animation on the page the given number of times slower, from its next load on, so a machine that
 * draws few frames a second still draws several during each fade and move. Animations the app drives from script
 * read the page's clock, and the ones the browser runs itself take the browser's own playback rate
 */
export async function slowAnimations(page: Page, times: number): Promise<void> {
  await page.addInitScript((slower) => {
    const now = performance.now.bind(performance)
    const start = now()
    performance.now = () => start + (now() - start) / slower
  }, times)
  const session = await page.context().newCDPSession(page)
  await session.send('Animation.enable')
  await session.send('Animation.setPlaybackRate', { playbackRate: 1 / times })
}

export async function startLayoutFrames(page: Page, probes: Record<string, ProbeTarget>): Promise<void> {
  await page.evaluate((targets) => {
    const frames: LayoutFrame[] = []
    const holder = window as unknown as { __layoutFrames: LayoutFrame[]; __layoutSampling: boolean }
    holder.__layoutFrames = frames
    holder.__layoutSampling = true
    const find = (target: ProbeTarget): HTMLElement | null => {
      if (typeof target === 'string') return document.querySelector<HTMLElement>(target)
      return (
        Array.from(document.querySelectorAll<HTMLElement>(target.selector)).find(
          (element) => element.textContent?.includes(target.text),
        ) ?? null
      )
    }
    const read = (target: ProbeTarget): ProbeFrame | null => {
      const element = find(target)
      if (!element) return null
      let opacity = 1
      for (let current: Element | null = element; current; current = current.parentElement) {
        opacity *= Number(getComputedStyle(current).opacity)
      }
      let layoutTop = 0
      for (let current: HTMLElement | null = element; current; current = current.offsetParent as HTMLElement | null) {
        layoutTop += current.offsetTop
      }
      const box = element.getBoundingClientRect()
      // A clip cuts at the padding edge, inside the border
      let [visibleRight, visibleBottom] = [box.right, box.bottom]
      for (let current = element.parentElement; current; current = current.parentElement) {
        const style = getComputedStyle(current)
        const clip = current.getBoundingClientRect()
        if (style.overflowX !== 'visible') {
          visibleRight = Math.min(visibleRight, clip.right - parseFloat(style.borderRightWidth))
        }
        if (style.overflowY !== 'visible') {
          visibleBottom = Math.min(visibleBottom, clip.bottom - parseFloat(style.borderBottomWidth))
        }
      }
      return {
        opacity,
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        layoutHeight: element.offsetHeight,
        layoutTop,
        visibleRight,
        visibleBottom,
      }
    }
    const tick = () => {
      const probes: Record<string, ProbeFrame | null> = {}
      for (const [name, target] of Object.entries(targets)) probes[name] = read(target)
      frames.push({ time: Number(document.timeline.currentTime), probes })
      if (holder.__layoutSampling) requestAnimationFrame(tick)
    }
    tick()
  }, probes)
}

/** Stops recording and returns every frame since `startLayoutFrames`, one more drawn first so the last is current */
export async function stopLayoutFrames(page: Page): Promise<LayoutFrame[]> {
  await nextFrame(page)
  return page.evaluate(() => {
    const holder = window as unknown as { __layoutFrames: LayoutFrame[]; __layoutSampling: boolean }
    holder.__layoutSampling = false
    return holder.__layoutFrames
  })
}

/**
 * The frames on which an element is on the page and partly faded, between gone and as drawn as it gets. A field
 * shown faded at rest, such as a disabled one, counts from its own resting opacity
 */
export function fadingFrames(frames: LayoutFrame[], name: string): ProbeFrame[] {
  const seen = frames.flatMap((frame) => (frame.probes[name] ? [frame.probes[name]] : []))
  const resting = Math.max(0, ...seen.map((probe) => probe.opacity))
  return seen.filter((probe) => probe.opacity > 0.02 && probe.opacity < resting - 0.02)
}

/** The frames on which a measure of an element sits more than a pixel from both its first and its last value */
export function movingFrames(frames: LayoutFrame[], name: string, measure: keyof ProbeFrame): number[] {
  return movingValues(
    frames.flatMap((frame) => {
      const seen = frame.probes[name]
      return seen ? [seen[measure]] : []
    }),
  )
}

/** The values, one a frame, that sit more than a pixel from both the first and the last */
export function movingValues(values: number[]): number[] {
  if (values.length === 0) return []
  const [first, last] = [values[0], values[values.length - 1]]
  return values.filter((value) => Math.abs(value - first) > 1 && Math.abs(value - last) > 1)
}
