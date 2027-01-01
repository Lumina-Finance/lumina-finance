import { useEffect, useRef, useState, type ReactNode } from 'react'
import DateField from '@/components/date-field/DateField'
import { FieldErrorLayout } from '@/components/forms/FieldErrorLayout'
import { SETUP_COLUMNS_CLASS } from '@/pages/settings/components/bank-connections-section/account-setup/Row'
import { START_DATE_FIELD } from '@/pages/settings/components/bank-connections-section/account-setup/utils'

const ERROR_ID = `${START_DATE_FIELD}-error`
const LABEL = 'Import transactions from'

/**
 * Holds the notices to a share of the screen, less on a short one so the rows keep their room, and scrolls them
 * past that. Nothing in a notice takes focus, so the box does while it scrolls, and the keyboard reaches what it
 * hides. The gap over the first notice then moves outside the box, so the notices never scroll against the date
 */
function NoticeBox({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [scrolls, setScrolls] = useState(false)

  useEffect(() => {
    if (!box.current || !content.current) return undefined
    const observer = new ResizeObserver(() => {
      if (box.current) setScrolls(box.current.scrollHeight > box.current.clientHeight)
    })
    observer.observe(box.current)
    observer.observe(content.current)
    return () => observer.disconnect()
  }, [])

  return (
    <div
      ref={box}
      className={`overflow-y-auto rounded-lg ${
        scrolls ? 'mt-4 max-h-[calc(min(30dvh,100dvh_-_520px)_-_1rem)]' : 'max-h-[min(30dvh,calc(100dvh_-_520px))]'
      }`}
      {...(scrolls ? { role: 'region', 'aria-label': 'Notices about the import date', tabIndex: 0 } : {})}
    >
      <div ref={content} className={scrolls ? '-mt-4' : undefined}>
        {children}
      </div>
    </div>
  )
}

type SetupStartDateProps = {
  value: string
  error: string | undefined
  disabled: boolean

  /** Whether it stays in view above the rows, where long notices would leave them too little room */
  pinned: boolean

  /** Why an import can't start on a day, or null for a day it can */
  describeRefusal: (iso: string) => string | null
  onChange: (value: string) => void
  onBlur: () => void

  /** The notices about what the date means for the accounts chosen */
  children: ReactNode
}

/**
 * The day the imports start on, in the same two columns as the rows it applies to, with its notices under it.
 * While it stays in view, several long notices scroll in a box of their own
 */
export function SetupStartDate({
  value,
  error,
  disabled,
  pinned,
  describeRefusal,
  onChange,
  onBlur,
  children,
}: SetupStartDateProps) {
  return (
    <div className="text-pretty">
      <div className={`grid items-start gap-y-1 ${SETUP_COLUMNS_CLASS}`}>
        <FieldErrorLayout
          rowClassName="min-[750px]:h-10 min-[750px]:items-center"
          label={
            <label htmlFor={START_DATE_FIELD} className="text-sm font-medium" style={{ color: 'var(--app-text)' }}>
              {LABEL}
            </label>
          }
          error={error}
          errorId={ERROR_ID}
          errorUnderField
        >
          <DateField
            id={START_DATE_FIELD}
            value={value}
            ariaLabel={LABEL}
            disabled={disabled}
            error={Boolean(error)}
            describedById={error ? ERROR_ID : undefined}
            isDateDisabled={(iso) => describeRefusal(iso) !== null}
            getDateDisabledReason={describeRefusal}
            onChange={onChange}
            onBlur={onBlur}
          />
        </FieldErrorLayout>
      </div>
      {pinned ? <NoticeBox>{children}</NoticeBox> : children}
    </div>
  )
}
