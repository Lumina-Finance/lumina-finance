import { useId, useRef, useState } from 'react'
import { useUpdateProfile } from '@/api/user'
import Dropdown from '@/components/dropdown/Dropdown'
import { useAuth } from '@/hooks/useAuth'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import { useToast } from '@/hooks/useToast'
import {
  joinSyncTime,
  splitSyncTime,
  SYNC_TIME_HOURS,
  SYNC_TIME_MINUTES,
  SYNC_TIME_PERIODS,
  type SyncTimeParts,
} from '@/pages/settings/components/bank-connections-section/syncTime'

const HOUR_OPTIONS = SYNC_TIME_HOURS.map((hour) => ({ value: hour, label: hour }))
const MINUTE_OPTIONS = SYNC_TIME_MINUTES.map((minute) => ({ value: minute, label: minute }))
const PERIOD_OPTIONS = SYNC_TIME_PERIODS.map((period) => ({ value: period, label: period }))

/**
 * Chooses when in the day, in the profile timezone, every bank connection syncs on its own, as an hour,
 * its minutes and the half of the day, so 48 times fit in three short lists
 *
 * A change saves as it is made and shows at once, and one made while another saves follows it. With no save
 * button to press, a message says when the time is saved, and a refused change goes back to the saved time
 * with the reason
 */
export function SyncTimeSetting() {
  const { user, setUser } = useAuth()
  const updateProfile = useUpdateProfile()
  const { showToast } = useToast()
  const readOnlyReason = useReadOnlyReason()
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const labelId = useId()
  const hintId = useId()
  const hourId = useId()
  const minuteId = useId()
  const periodId = useId()
  const wanted = useRef<string | null>(null)
  const isSaving = useRef(false)
  if (!user) return null
  const shown = splitSyncTime(pending ?? user.bank_sync_time)

  // A change made while another saves waits for it and then saves in turn, so neither is lost and the
  // server never takes two at once
  const choose = async (change: Partial<SyncTimeParts>) => {
    const time = joinSyncTime({ ...shown, ...change })
    if (time === (pending ?? user.bank_sync_time)) return
    setError(null)
    setPending(time)
    wanted.current = time
    if (isSaving.current) return
    isSaving.current = true
    let saved = user.bank_sync_time
    try {
      while (wanted.current !== null && wanted.current !== saved) {
        const next: string = wanted.current
        const updated = await updateProfile.mutateAsync({ bank_sync_time: next })
        setUser(updated)
        saved = updated.bank_sync_time
      }
      showToast({ status: 'success', text: 'Daily sync time saved.' })
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Failed to save. Please try again.')
    } finally {
      wanted.current = null
      isSaving.current = false
      setPending(null)
    }
  }

  const shared = {
    // On a phone the three share the row's full width, so they end where the search field below ends. Wider
    // screens give each the room for the chosen option's label beside its check mark once the list opens
    className: 'min-w-0 flex-1 sm:w-22 sm:flex-none',
    // The lists hold short values, so each opens no wider than its field and the other two stay in sight
    matchFieldWidth: true,
    describedBy: hintId,
    disabled: readOnlyReason !== null,
    disabledReason: readOnlyReason ?? undefined,
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p id={labelId} className="text-sm font-medium" style={{ color: 'var(--app-text)' }}>
            Daily sync time
          </p>
          <p id={hintId} className="text-xs text-pretty" style={{ color: 'var(--app-text-muted)' }}>
            Your linked accounts sync once a day, shortly after this time.
          </p>
        </div>
        <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto">
          {/* Each list is named by the setting and its own part, so a screen reader tells the three apart */}
          <span id={hourId} className="sr-only">
            hour
          </span>
          <span id={minuteId} className="sr-only">
            minutes
          </span>
          <span id={periodId} className="sr-only">
            AM or PM
          </span>
          <Dropdown
            {...shared}
            labelledBy={`${labelId} ${hourId}`}
            options={HOUR_OPTIONS}
            value={shown.hour}
            onChange={(hour) => void choose({ hour })}
          />
          <Dropdown
            {...shared}
            labelledBy={`${labelId} ${minuteId}`}
            options={MINUTE_OPTIONS}
            value={shown.minute}
            onChange={(minute) => void choose({ minute: minute as SyncTimeParts['minute'] })}
          />
          <Dropdown
            {...shared}
            labelledBy={`${labelId} ${periodId}`}
            options={PERIOD_OPTIONS}
            value={shown.period}
            onChange={(period) => void choose({ period: period as SyncTimeParts['period'] })}
          />
        </div>
      </div>
      {error && (
        <p role="alert" className="text-sm" style={{ color: 'var(--app-negative)' }}>
          {error}
        </p>
      )}
    </div>
  )
}
