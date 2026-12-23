import { useId } from 'react'
import { Snowflake } from 'lucide-react'
import { Switch } from '@/components/forms/Switch'
import { useHolidayEffects } from '@/hooks/useHolidayEffects'

/**
 * Renders the switch that turns the holiday effects on and off, only while a lasting effect runs. The New Year
 * fireworks play once and are gone, so there is nothing to turn off by then
 */
export function NavigationHolidayEffectsToggle() {
  const { holiday, effectsOn, setEffectsOn } = useHolidayEffects()
  const switchId = useId()
  if (holiday !== 'christmas') return null

  return (
    <label htmlFor={switchId} className="app-nav-holiday">
      <span className="app-nav-lead">
        <Snowflake size={17} strokeWidth={1.75} aria-hidden />
      </span>
      <span className="app-nav-link-label whitespace-nowrap">Holiday effects</span>
      <span className="app-nav-holiday-switch">
        <Switch id={switchId} checked={effectsOn} onChange={setEffectsOn} />
      </span>
    </label>
  )
}
