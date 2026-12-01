import { Checkbox } from '@/components/forms/Checkbox'

type CheckboxOptionProps = {
  checked: boolean
  disabled: boolean
  label: string

  /** The line under the label, saying what ticking the option does, left out where the label says it all */
  description?: string
  onToggle: () => void
}

/**
 * A checkbox with its label and, where given, a muted line beneath, for an option in a dialogue. The checkbox
 * is the keyboard and assistive target, so the text beside it only has to take a click
 */
export function CheckboxOption({ checked, disabled, label, description, onToggle }: CheckboxOptionProps) {
  return (
    <div className="flex items-start gap-3">
      <Checkbox checked={checked} disabled={disabled} label={label} onChange={onToggle} />
      <div className="min-w-0 cursor-pointer" onClick={onToggle}>
        <p className="text-sm font-medium leading-5" style={{ color: 'var(--app-text)' }}>
          {label}
        </p>
        {description && (
          <p className="text-xs" style={{ color: 'var(--app-text-muted)' }}>
            {description}
          </p>
        )}
      </div>
    </div>
  )
}
