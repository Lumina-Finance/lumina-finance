/**
 * Covers what the provider sign-in requests raise when the server refuses them
 *
 * These tests catch regressions where a provider sign-in the server explained nothing about reaches
 * the sign-in or callback page as a status code rather than the friendly sentence
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/auth'
import { beginOidcSignIn, completeOidcSignup, fetchOidcProviders } from '@/api/oidc/requests'

const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

describe('a refused provider sign-in request', () => {
  it.each([
    ['no body', () => new Response('', { status: 502 })],
    [
      'an explanation that is not the email conflict',
      () => new Response(JSON.stringify({ detail: { code: 'other' } }), { status: 502 }),
    ],
  ])('says something went wrong, keeping the status, for %s', async (_label, respond) => {
    fetchMock.mockResolvedValueOnce(respond())

    const error = await fetchOidcProviders().catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ message: 'Oops, something went wrong. Please try again.', status: 502 })
  })

  it('passes on the sentence the server explained the refusal with', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ detail: 'Unknown provider' }), { status: 404 }))

    await expect(beginOidcSignIn('nowhere')).rejects.toMatchObject({ message: 'Unknown provider', status: 404 })
  })
})

describe('starting a provider sign-in', () => {
  const answer = () => new Response(JSON.stringify({ authorization_url: 'https://id.example.test/go' }))

  it('sends no body for an ordinary sign-in', async () => {
    fetchMock.mockResolvedValueOnce(answer())

    await beginOidcSignIn('example')

    expect(fetchMock.mock.calls[0][1].body).toBeUndefined()
  })

  it('sends the token of an emailed sign-up link', async () => {
    fetchMock.mockResolvedValueOnce(answer())

    await beginOidcSignIn('example', 'link-token')

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ signup_token: 'link-token' })
  })
})

describe('finishing a provider sign-up', () => {
  const payload = {
    onboarding_token: 'onboarding',
    first_name: 'Ada',
    tz: 'America/Toronto',
    base_currency: 'CAD',
  }

  it('resolves with nothing when the server answers with no content', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))

    await expect(completeOidcSignup(payload)).resolves.toBeUndefined()
  })
})
