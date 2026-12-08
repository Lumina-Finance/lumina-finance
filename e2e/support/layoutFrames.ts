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
}

/** Every probed element on one frame, null for one not on the page */
export interface LayoutFrame {
  time: number
  probes: Record<string, ProbeFrame | null>
}

/**
 * Marks an element so the recorder still finds it while it leaves, and returns the selector that finds it
 */
export async function probe(target: Locator, name: string): Promise<string> {
  await target.evaluate((element, value) => element.setAttribute('data-probe', value), name)
  return `[data-probe="${name}"]`
}

/**
 * Records each element the selectors find on every frame until `stopLayoutFrames` is called. A selector that
 * finds nothing records null, so an element that arrives or leaves shows when it does
 */
export async function startLayoutFrames(page: Page, probes: Record<string, string>): Promise<void> {
  await page.evaluate((selectors) => {
    const frames: LayoutFrame[] = []
    const holder = window as unknown as { __layoutFrames: LayoutFrame[]; __layoutSampling: boolean }
    holder.__layoutFrames = frames
    holder.__layoutSampling = true
    const read = (selector: string): ProbeFrame | null => {
      const element = document.querySelector<HTMLElement>(selector)
      if (!element) return null
      let opacity = 1
      for (let current: Element | null = element; current; current = current.parentElement) {
        opacity *= Number(getComputedStyle(current).opacity)
      }
      const box = element.getBoundingClientRect()
      return { opacity, x: box.x, y: box.y, width: box.width, height: box.height, layoutHeight: element.offsetHeight }
    }
    const tick = () => {
      const probes: Record<string, ProbeFrame | null> = {}
      for (const [name, selector] of Object.entries(selectors)) probes[name] = read(selector)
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

/** The frames on which an element is on the page and partly faded, between gone and fully drawn */
export function fadingFrames(frames: LayoutFrame[], name: string): ProbeFrame[] {
  return frames.flatMap((frame) => {
    const seen = frame.probes[name]
    return seen && seen.opacity > 0.02 && seen.opacity < 0.98 ? [seen] : []
  })
}

/** The frames on which a measure of an element sits more than a pixel from both its first and its last value */
export function movingFrames(frames: LayoutFrame[], name: string, measure: keyof ProbeFrame): number[] {
  const values = frames.flatMap((frame) => {
    const seen = frame.probes[name]
    return seen ? [seen[measure]] : []
  })
  if (values.length === 0) return []
  const [first, last] = [values[0], values[values.length - 1]]
  return values.filter((value) => Math.abs(value - first) > 1 && Math.abs(value - last) > 1)
}
