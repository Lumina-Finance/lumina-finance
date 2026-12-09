/** The parts the daily sync time is chosen in: an hour on a 12-hour clock, the minutes and the half of the day */
export type SyncTimeParts = {
  hour: string
  minute: SyncTimeMinute
  period: SyncTimePeriod
}

export type SyncTimeMinute = '00' | '30'
export type SyncTimePeriod = 'AM' | 'PM'

export const SYNC_TIME_HOURS = ['12', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11']
export const SYNC_TIME_MINUTES: SyncTimeMinute[] = ['00', '30']
export const SYNC_TIME_PERIODS: SyncTimePeriod[] = ['AM', 'PM']

/**
 * Split the saved time, as the server sends it in "HH:MM:SS", into the parts the setting shows
 *
 * The server only holds times on the hour or half hour
 */
export function splitSyncTime(saved: string): SyncTimeParts {
  const [hours, minutes] = saved.split(':').map(Number)
  return {
    hour: String(hours % 12 === 0 ? 12 : hours % 12),
    minute: minutes === 30 ? '30' : '00',
    period: hours < 12 ? 'AM' : 'PM',
  }
}

/** Join the parts the setting shows into the "HH:MM:SS" time the server takes */
export function joinSyncTime({ hour, minute, period }: SyncTimeParts): string {
  const hours = (Number(hour) % 12) + (period === 'PM' ? 12 : 0)
  return `${String(hours).padStart(2, '0')}:${minute}:00`
}
