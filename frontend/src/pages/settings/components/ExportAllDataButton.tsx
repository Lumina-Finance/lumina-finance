import { Download, LoaderCircle } from 'lucide-react'
import { IconLabel } from '@/components/IconLabel'

type ExportAllDataButtonProps = {
  exporting: boolean
  onExport: () => void
}

/**
 * Settings menu item that opens the dialogue for exporting all the user's data, under Migrate in both
 * settings menus and styled like it. While a download runs it is disabled and spins in place of its icon
 */
export default function ExportAllDataButton({ exporting, onExport }: ExportAllDataButtonProps) {
  return (
    <button type="button" className="app-nav-link" onClick={onExport} disabled={exporting} aria-busy={exporting}>
      <IconLabel>
        {exporting ? (
          <LoaderCircle
            size={17}
            strokeWidth={1.75}
            className="shrink-0 animate-spin motion-reduce:animate-none"
            aria-hidden
          />
        ) : (
          <Download size={17} strokeWidth={1.75} className="shrink-0" aria-hidden />
        )}
        Export all data
      </IconLabel>
    </button>
  )
}
