import type { DataExportRange } from '@/api/user'

/**
 * Names the downloaded archive after its range, or after the day it was made for all time, in the
 * user's profile timezone. The server names its download the same way
 *
 * @param today - The day as "YYYY-MM-DD"
 * @param range - The days the archive keeps
 */
export function getDataExportFilename(today: string, range: DataExportRange = {}): string {
  const { from, to } = range
  const days = from && to ? `${from}-to-${to}` : from ? `from-${from}` : to ? `until-${to}` : today
  return `lumina-finance-export-${days}.zip`
}
