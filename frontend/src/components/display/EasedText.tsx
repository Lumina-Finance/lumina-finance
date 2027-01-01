import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CONTENT_EASE_CURVE, CONTENT_EASE_MS, prefersReducedMotion } from '@/utils/widthEase'
import { findNewWords, splitWords } from '@/utils/words'

const EASING = `cubic-bezier(${CONTENT_EASE_CURVE.join(', ')})`
const EASE_TIMING = { duration: CONTENT_EASE_MS, easing: EASING }

// The old sentence is gone before the new one shows, so no word is ever drawn over another. In this long the
// height moves less than a line, so the last line of either sentence stays within a callout's padding
const LEAVE_MS = 80

// Holds the first value until the old sentence is gone, then jumps to the second
const SWAP_TIMING = { duration: LEAVE_MS, easing: 'step-end', fill: 'both' } as const

/**
 * A sentence that may change while it shows. The words it loses fade out, then the new ones fade in, and the
 * words in both stay whole. The height eases from the start of the change when the new sentence takes more or
 * fewer lines, so it moves as one with a notice opening or closing beside it. The first sentence doesn't fade
 */
export function EasedText({ text }: { text: string }) {
  const box = useRef<HTMLSpanElement>(null)
  const sentence = useRef<HTMLSpanElement>(null)
  const leaving = useRef<HTMLSpanElement>(null)
  const drawnSize = useRef({ width: 0, height: 0 })

  // The sentence before stands in front of the new one until the words it loses have faded out
  const [drawn, setDrawn] = useState<{ text: string; before: string | null }>({ text, before: null })
  if (text !== drawn.text) setDrawn({ text, before: prefersReducedMotion() ? null : drawn.text })

  // Follows the size as it is drawn, since turning a phone changes it with no new text
  useEffect(() => {
    const element = box.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      // A whole number could round under the sentence's width and wrap its last word
      drawnSize.current = { width: entry.borderBoxSize[0].inlineSize, height: element.offsetHeight }
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const { text: shown, before } = drawn
  useLayoutEffect(() => {
    const old = leaving.current
    const current = sentence.current
    if (before === null || !box.current || !old || !current) return
    const fades: Animation[] = []

    // The old sentence keeps the lines it was drawn with, whatever room the new one takes
    old.style.width = `${drawnSize.current.width}px`
    findNewWords(splitWords(shown), splitWords(before)).forEach((isLeaving, index) => {
      if (isLeaving)
        fades.push(
          old.children[index].animate([{ opacity: 1 }, { opacity: 0 }], {
            duration: LEAVE_MS,
            easing: EASING,
            fill: 'forwards',
          }),
        )
    })
    const swap = old.animate([{ opacity: 1 }, { opacity: 0 }], SWAP_TIMING)
    fades.push(swap, current.animate([{ opacity: 0 }, { opacity: 1 }], SWAP_TIMING))
    findNewWords(splitWords(before), splitWords(shown)).forEach((isNew, index) => {
      if (isNew) {
        fades.push(
          current.children[index].animate([{ opacity: 0 }, { opacity: 1 }], {
            ...EASE_TIMING,
            delay: LEAVE_MS,
            fill: 'backwards',
          }),
        )
      }
    })

    const from = drawnSize.current.height
    const to = box.current.offsetHeight
    if (from !== to) {
      fades.push(box.current.animate([{ height: `${from}px` }, { height: `${to}px` }], EASE_TIMING))
    }
    swap.onfinish = () => setDrawn((now) => (now.text === shown ? { ...now, before: null } : now))
    return () => {
      // Taking the old sentence away runs this too, and the new words are still fading in then
      if (swap.playState !== 'finished') fades.forEach((fade) => fade.cancel())
    }
  }, [shown, before])

  return (
    <span ref={box} className="relative block">
      <span ref={sentence}>
        {splitWords(shown).map((word, index) => (
          <span key={index}>{word}</span>
        ))}
      </span>
      {before !== null && (
        <span key={before} ref={leaving} className="absolute left-0 top-0" aria-hidden>
          {splitWords(before).map((word, index) => (
            <span key={index}>{word}</span>
          ))}
        </span>
      )}
    </span>
  )
}
