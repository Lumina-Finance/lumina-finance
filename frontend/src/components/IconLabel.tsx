import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { fitIconToText } from '@/components/iconLabelFit'

interface IconLabelProps {
  className?: string
  children: ReactNode
}

/**
 * An icon beside text, with the icon's drawing 8px from the text and its middle on the middle of the
 * capitals, whatever the icon. Icons are drawn smaller than their boxes by an amount of their own, so a
 * fixed gap between the boxes leaves some drawings further from the text than others
 *
 * Put the icon, an svg or an image, first among the children and the text after it. A word that is hidden
 * at some widths takes no gap there, and the icon stays in the middle of its button
 */
export function IconLabel({ className = '', children }: IconLabelProps) {
  const containerRef = useRef<HTMLSpanElement>(null)

  // Every render, since the icon can change with it, such as a selected item drawing its icon heavier
  useLayoutEffect(() => {
    if (containerRef.current) fitIconToText(containerRef.current)
  })

  // The word can appear as the width changes, a component inside can swap the icon on its own, and the
  // font can arrive after the first fit
  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return undefined

    const fit = () => fitIconToText(container)
    const resizes = new ResizeObserver(fit)
    resizes.observe(container)
    const swaps = new MutationObserver(fit)
    swaps.observe(container, { childList: true, subtree: true })
    document.fonts?.addEventListener('loadingdone', fit)
    return () => {
      resizes.disconnect()
      swaps.disconnect()
      document.fonts?.removeEventListener('loadingdone', fit)
    }
  }, [])

  return (
    <span ref={containerRef} data-icon-label="" className={`inline-flex items-center ${className}`}>
      {children}
    </span>
  )
}
