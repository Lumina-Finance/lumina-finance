import { Fireworks } from '@/components/holiday-effects/Fireworks'
import { useNewYearFireworks } from '@/pages/dashboard/hooks/useNewYearFireworks'

/**
 * Plays the New Year fireworks over the dashboard. Kept apart from the page so that its watch on the
 * page's loading redraws nothing else
 */
export function NewYearFireworks() {
  const { playing, endFireworks } = useNewYearFireworks()
  return <Fireworks playing={playing} onEnd={endFireworks} />
}
