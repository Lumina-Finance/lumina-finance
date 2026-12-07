import type React from 'react'
import { CircleHelp } from 'lucide-react'
import IconTooltip from '@/components/tooltips/IconTooltip'

/**
 * Title and description heading above a settings section, wrapping a plain string description
 * in a paragraph and rendering anything richer as it was given
 *
 * @param description - Left out for a section with nothing to say under its title
 * @param help - How the section works, behind a question mark after the description, for a section
 * whose workings would otherwise need a paragraph
 */
export default function SettingsSectionHeader({
  title,
  description,
  help,
}: {
  title: string
  description?: React.ReactNode
  help?: React.ReactNode
}) {
  return (
    <div className="app-section-header">
      <h2 className="app-section-title">{title}</h2>
      {description !== undefined && (
        <div className="app-section-description flex items-center gap-2">
          <div className="space-y-2">{typeof description === 'string' ? <p>{description}</p> : description}</div>
          {help !== undefined && (
            <IconTooltip
              label={`How ${title.toLowerCase()} works`}
              icon={CircleHelp}
              placement="bottom"
              widthClassName="w-72"
            >
              {help}
            </IconTooltip>
          )}
        </div>
      )}
    </div>
  )
}
