/**
 * Guards the name of the saved archive so the files of a history split into ranges can be told apart, and
 * which export failures the identity check's dialogue keeps. The server's download name follows the same
 * rule. A refused password stays in the dialogue to be retried. A file that could not be made closes it
 * and a message follows
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { authenticatedRequestMock } = vi.hoisted(() => ({
  authenticatedRequestMock: vi.fn(),
}))

vi.mock('@/api/client', () => ({
  authenticatedFetch: vi.fn(),
  authenticatedRequest: authenticatedRequestMock,
}))

import { ApiError } from '@/api/auth'
import { fetchExportInParts } from '@/api/shared/exportParts'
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
    expect(getDataExportFilename('2026-11-30', { from: '2014-01-01' })).toBe(
      'lumina-finance-export-from-2014-01-01.zip',
    )
    expect(getDataExportFilename('2026-11-30', { to: '2013-12-31' })).toBe('lumina-finance-export-until-2013-12-31.zip')
  })
})

beforeEach(() => {
  authenticatedRequestMock.mockReset()
})

describe('isStepUpRefusal', () => {
  it.each([400, 401, 403, 429])('keeps a %i, which the identity check answers with', (status) => {
    expect(isStepUpRefusal(new ApiError('Refused', status))).toBe(true)
  })

  it.each([404, 409, 410, 500, 503])('lets a %i close the dialogue, since the file could not be made', (status) => {
    expect(isStepUpRefusal(new ApiError('Failed', status))).toBe(false)
  })

  it('lets a later part close the dialogue whatever its status, since only the first part asks for the identity check', async () => {
    authenticatedRequestMock
      .mockResolvedValueOnce(new Response('a', { headers: { 'Export-Part-Index': '0', 'Export-Next-Part': 'token' } }))
      .mockRejectedValueOnce(new ApiError('Session expired', 401))

    const failure = await fetchExportInParts('/me/export').catch((error: unknown) => error)

    expect(failure).toMatchObject({ status: 401 })
    expect(isStepUpRefusal(failure)).toBe(false)
  })

  it('keeps the first part refused for the password in the dialogue', async () => {
    authenticatedRequestMock.mockRejectedValueOnce(new ApiError('Invalid credentials', 401))

    const failure = await fetchExportInParts('/me/export').catch((error: unknown) => error)

    expect(isStepUpRefusal(failure)).toBe(true)
  })

  it('lets a lost connection close the dialogue', () => {
    expect(isStepUpRefusal(new TypeError('Failed to fetch'))).toBe(false)
  })
})
