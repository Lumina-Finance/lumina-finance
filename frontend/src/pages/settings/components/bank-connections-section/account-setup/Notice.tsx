import { useState } from 'react'
import type { LucideIcon } from 'lucide-react'
import { EasedText } from '@/components/display/EasedText'
import { InfoCallout } from '@/components/InfoCallout'

type SetupNoticeProps = {
  /** Null closes the notice */
  text: string | null
  tone?: 'info' | 'review'

  /** Stands in for the info icon */
  icon?: LucideIcon
}

/**
 * A notice under the start date. It opens and closes by height and stays in the page while closed, so one
 * closing, another opening and a third changing its sentence all start on the same frame and the rows below
 * move once. AnimatePresence starts the one arriving a frame late, and the rows would dip first
 */
export function SetupNotice({ text, tone, icon }: SetupNoticeProps) {
  // The last text, kept while the notice closes
  const [shown, setShown] = useState({ text, opening: 0 })
  const [wasOpen, setWasOpen] = useState(text !== null)
  const isOpen = text !== null
  if (isOpen !== wasOpen) setWasOpen(isOpen)

  // An opening with other text draws it afresh, so nothing fades from the text it closed with
  if (isOpen && text !== shown.text) setShown({ text, opening: wasOpen ? shown.opening : shown.opening + 1 })

  return (
    <div
      className={`grid overflow-hidden transition-[grid-template-rows,opacity,visibility] motion-reduce:transition-none ${
        isOpen ? 'visible opacity-100' : 'invisible opacity-0'
      }`}
      style={{ gridTemplateRows: isOpen ? '1fr' : '0fr' }}
    >
      <div className="min-h-0 min-w-0">
        {shown.text !== null && (
          <div className="pt-4">
            <InfoCallout tone={tone} icon={icon}>
              <EasedText key={shown.opening} text={shown.text} />
            </InfoCallout>
          </div>
        )}
      </div>
    </div>
  )
}
