import { useId } from 'react'
import Dropdown from '@/components/dropdown/Dropdown'
import { ImportStep } from '@/pages/imports/components'
import type { ImportDataSource } from '@/pages/imports/types'
import { getDataSourceOptions } from '@/pages/imports/utils/dataSourceOptions'

/**
 * First step of the import flow, letting the user choose which app the export came from before any
 * file is staged
 *
 * @param sources - The sources the page offers
 */
export function ImportSourceStep({
  value,
  sources,
  onChange,
}: {
  value: ImportDataSource
  sources: readonly ImportDataSource[]
  onChange: (value: ImportDataSource) => void
}) {
  const titleId = useId()

  return (
    <ImportStep index="00" title="Data source" titleId={titleId} description="Choose the app the export came from.">
      <Dropdown
        labelledBy={titleId}
        options={getDataSourceOptions(sources)}
        value={value}
        onChange={(next) => onChange(next as ImportDataSource)}
      />
    </ImportStep>
  )
}
