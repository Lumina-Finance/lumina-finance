import type React from 'react'
import { CircleHelp } from 'lucide-react'
import IconTooltip from '@/components/tooltips/IconTooltip'

/**
 * Title and description heading above a settings section, wrapping a plain string description
 * in a paragraph and rendering anything richer as it was given
 *
 * @param description - Left out for a section with nothing to say under its title
 * @param help - How the section works, behind a question mark, for a section
 * whose workings would otherwise need a paragraph. It sits right after the title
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
      {/* The question mark sits right after the title, so it reads as part of the heading rather than as
          a control of its own beside the description */}
      <div className="flex items-center gap-2">
        <h2 className="app-section-title">{title}</h2>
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
      {description !== undefined && (
        <div className="app-section-description space-y-2">
          {typeof description === 'string' ? <p>{description}</p> : description}
        </div>
      )}
    </div>
  )
}
