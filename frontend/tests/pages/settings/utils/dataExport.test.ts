/**
 * Guards the name of the saved archive so the files of a history split into ranges can be told apart.
 * The server's download name follows the same rule
 */
import { expect, it } from 'vitest'
import { getDataExportFilename } from '@/pages/settings/utils/dataExport'

it('names an export of all time after the day it was made', () => {
  expect(getDataExportFilename('2026-11-30')).toBe('lumina-finance-export-2026-11-30.zip')
  expect(getDataExportFilename('2026-11-30', {})).toBe('lumina-finance-export-2026-11-30.zip')
})

it('names a range after its days, whatever the day it was made', () => {
  expect(getDataExportFilename('2026-11-30', { from: '2005-01-01', to: '2013-12-31' })).toBe(
    'lumina-finance-export-2005-01-01-to-2013-12-31.zip',
  )
})

it('names a range with only one end after that end', () => {
  expect(getDataExportFilename('2026-11-30', { from: '2014-01-01' })).toBe('lumina-finance-export-from-2014-01-01.zip')
  expect(getDataExportFilename('2026-11-30', { to: '2013-12-31' })).toBe('lumina-finance-export-until-2013-12-31.zip')
})
