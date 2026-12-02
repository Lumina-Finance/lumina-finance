import { Coffee } from 'lucide-react'
import { MAINTENANCE_MESSAGE } from '@/api/auth'
import { NavigationBrand } from '@/components/navigation/parts/Brand'

export const MAINTENANCE_HEADING = "We'll be back soon"

/**
 * The heading beside a coffee cup in a soft bronze circle, with the maintenance sentence under them
 *
 * It draws no container of its own, so each screen places it. A maintenance is no alarm, so it takes
 * the cup rather than the warning triangle the failure screens carry, and it offers no control: the
 * person refreshes the page by hand, and that refresh asks the server again
 */
export function MaintenanceMessage() {
  return (
    <>
      <div className="flex items-center gap-4">
        <span
          className="flex size-12 shrink-0 items-center justify-center rounded-full"
          style={{ backgroundColor: 'var(--app-accent-soft)', color: 'var(--app-accent)' }}
        >
          <Coffee size={22} strokeWidth={2} aria-hidden />
        </span>

        <h1 className="font-serif text-3xl font-normal tracking-tight sm:text-4xl">{MAINTENANCE_HEADING}</h1>
      </div>

      <p className="mt-4 text-base leading-relaxed" style={{ color: 'var(--app-text-muted)' }}>
        {MAINTENANCE_MESSAGE}
      </p>
    </>
  )
}

/**
 * A whole window of it: the logo in the top-left corner, and the message in the middle of what is left
 * below it, both across and down, with its own lines aligned to the left. The window's colours come
 * from whatever holds it
 *
 * @param messageId - The id the message sits under, for a dialogue that names it as its description
 */
export function MaintenanceWindow({ messageId }: { messageId?: string }) {
  return (
    <div className="flex min-h-[100dvh] flex-col px-5 py-6 sm:px-10 sm:py-8">
      {/* The wordmark repeats what the sentence says, so a screen reader skips it */}
      <div aria-hidden>
        <NavigationBrand />
      </div>

      <div className="flex flex-1 items-center justify-center">
        <div id={messageId} className="w-full max-w-lg pb-16">
          <MaintenanceMessage />
        </div>
      </div>
    </div>
  )
}
