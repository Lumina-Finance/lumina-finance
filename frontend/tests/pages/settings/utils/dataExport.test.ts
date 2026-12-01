/**
 * Guards the name of the saved archive so the files of a history split into ranges can be told apart, and
 * which export failures the identity check's dialogue keeps. The server's download name follows the same
 * rule. A refused password stays in the dialogue to be retried. A file that could not be made closes it
 * and a message follows
 */
import { describe, expect, it } from 'vitest'
import { ApiError } from '@/api/auth'
import { getDataExportFilename, isStepUpRefusal } from '@/pages/settings/utils/dataExport'

describe('getDataExportFilename', () => {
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
})

describe('isStepUpRefusal', () => {
  it.each([400, 401, 403, 429])('keeps a %i, which the identity check answers with', (status) => {
    expect(isStepUpRefusal(new ApiError('Refused', status))).toBe(true)
  })

  it.each([404, 409, 410, 500, 503])('lets a %i close the dialogue, since the file could not be made', (status) => {
    expect(isStepUpRefusal(new ApiError('Failed', status))).toBe(false)
  })

  it('lets a lost connection close the dialogue', () => {
    expect(isStepUpRefusal(new TypeError('Failed to fetch'))).toBe(false)
  })
})
