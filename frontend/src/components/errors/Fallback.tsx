import FailureBlock from '@/components/errors/FailureBlock'
import { MaintenanceMessage, MaintenanceWindow } from '@/components/errors/MaintenanceMessage'
import { useMaintenanceFailure } from '@/components/errors/useMaintenanceFailure'
import { useServerReachability } from '@/hooks/useServerReachability'

export type FallbackVariant = 'card' | 'screen'

interface FallbackProps {
  componentStack: string | null
  error: unknown

  // Keeps the reload from emptying this browser's storage. Set it where the failure is known to be a
  // network one, since the wipe exists to clear state that could have caused a render error, and it
  // otherwise takes the theme, the sidebar width and the whole cached query data with it for nothing
  preserveStoredData?: boolean

  variant: FallbackVariant
}

/**
 * The recovery screen shown in place of whatever failed to render
 *
 * The card variant sits in the page area with the navigation still beside it, the screen variant
 * stands alone when there is no app left around it. Both carry the same message and actions, since
 * from the user's side the difference is only how much of the app is still there
 */
export default function Fallback({ componentStack, error, preserveStoredData = false, variant }: FallbackProps) {
  // Until the probe comes back the message assumes a bug, since that is the only thing the user
  // can act on. An unreachable server rewrites it rather than the other way round
  const serverUnreachable = useServerReachability() === 'unreachable'

  // A server in maintenance is no bug and no unreachable server
  const isMaintenance = useMaintenanceFailure(error)

  if (isMaintenance) {
    // The same message as the screen covering the app during a maintenance, and with no recovery
    // control, since the person's next refresh is what asks the server again
    return variant === 'screen' ? (
      <div style={{ backgroundColor: 'var(--app-bg)' }}>
        <MaintenanceWindow />
      </div>
    ) : (
      <div className="flex min-h-[70dvh] items-center">
        <div className="w-full max-w-lg">
          <MaintenanceMessage />
        </div>
      </div>
    )
  }

  const content = (
    <FailureBlock
      componentStack={componentStack}
      error={error}
      // The last word and the face are held together, or a narrow screen breaks between them and
      // leaves the bracket opening the next line as stray punctuation
      heading={
        <>
          OK this was not in the{' '}
          <span className="whitespace-nowrap">
            plan <span aria-hidden>:(</span>
          </span>
        </>
      }
      preserveStoredData={preserveStoredData}
      serverUnreachable={serverUnreachable}
      size={variant}
    />
  )

  if (variant === 'screen') {
    return (
      <div
        className="flex min-h-[100dvh] items-center justify-center px-4"
        style={{ backgroundColor: 'var(--app-bg)' }}
      >
        <div className="w-full max-w-md">{content}</div>
      </div>
    )
  }

  return (
    // The page area is taller than the card, so the height gives it something to sit in the middle
    // of rather than hugging the top of the content column
    <div className="flex min-h-[70dvh] items-center justify-center">
      <div
        className="w-full max-w-md rounded-2xl border p-6"
        style={{ backgroundColor: 'var(--app-surface-soft)', borderColor: 'var(--app-border)' }}
      >
        {content}
      </div>
    </div>
  )
}
