// Covers how the build picks and checks the Python packages it ships: a file that doesn't match its
// hash fails the build, and a package without a pure wheel at the lock's version falls back only to a
// final release nobody yanked. A JSON download asks again when its connection breaks. Run with npm
// test in the demo folder

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { afterEach, describe, it, mock } from 'node:test'
import { download, downloadJson } from './download.mjs'
import { findPureWheel } from './python-packages.mjs'

const sha256 = (text) => createHash('sha256').update(text).digest('hex')

// Answers each address from the given map, as the network would
function serve(files) {
  mock.method(globalThis, 'fetch', async (url) => {
    if (!(url in files)) return new Response('', { status: 404 })
    const body = files[url]
    return new Response(typeof body === 'string' ? body : JSON.stringify(body))
  })
}

afterEach(() => mock.restoreAll())

describe('download', () => {
  it('gives back a file that matches its hash', async () => {
    serve({ 'https://files.example/a.whl': 'wheel' })

    const bytes = await download('https://files.example/a.whl', sha256('wheel'))

    assert.equal(new TextDecoder().decode(bytes), 'wheel')
  })

  it('fails on a file that doesn’t match its hash', async () => {
    serve({ 'https://files.example/a.whl': 'changed wheel' })

    await assert.rejects(download('https://files.example/a.whl', sha256('wheel')), /doesn't match the hash/)
  })
})

describe('downloadJson', () => {
  // Breaks the connection for the first given number of requests, then answers
  function breakFirst(count, body) {
    let calls = 0
    const fetch = mock.method(globalThis, 'fetch', async () => {
      calls += 1
      if (calls <= count) throw new TypeError('terminated')
      return new Response(JSON.stringify(body))
    })
    return fetch
  }

  it('asks again when the connection breaks, and gives back the answer', async () => {
    const fetch = breakFirst(2, [{ date: '2026-11-13', quote: 'CAD', rate: 1.6 }])

    assert.deepEqual(await downloadJson('https://rates.example/'), [{ date: '2026-11-13', quote: 'CAD', rate: 1.6 }])
    assert.equal(fetch.mock.callCount(), 3)
  })

  it('fails once the connection has broken three times', async () => {
    const fetch = breakFirst(3, [])

    await assert.rejects(downloadJson('https://rates.example/'), /terminated/)
    assert.equal(fetch.mock.callCount(), 3)
  })

  it('fails at once on a refusal, which asking again would not change', async () => {
    serve({})

    await assert.rejects(downloadJson('https://rates.example/'), /answered 404/)
    assert.equal(globalThis.fetch.mock.callCount(), 1)
  })
})

describe('findPureWheel', () => {
  it('takes the lock’s own wheel and hash without asking PyPI', async () => {
    serve({})
    const wheel = { url: 'https://files.example/attrs-25.1.0-py3-none-any.whl', sha256: 'abc' }

    assert.deepEqual(await findPureWheel({ name: 'attrs', version: '25.1.0', wheel }), { ...wheel, version: '25.1.0' })
  })

  it('falls back to the newest final release before the lock’s, leaving out yanked and pre-releases', async () => {
    const pure = (version, extra = {}) => ({
      filename: `cbor2-${version}-py3-none-any.whl`,
      url: `https://files.example/cbor2-${version}.whl`,
      digests: { sha256: `hash-${version}` },
      yanked: false,
      ...extra,
    })
    serve({
      'https://pypi.org/pypi/cbor2/json': {
        releases: {
          '5.8.0': [pure('5.8.0')],
          '5.9.0': [pure('5.9.0')],
          '6.0.0': [pure('6.0.0', { yanked: true })],
          '6.1.0rc1': [pure('6.1.0rc1')],
          '6.3.0': [],
        },
      },
    })

    const wheel = await findPureWheel({ name: 'cbor2', version: '6.3.0', wheel: null })

    assert.deepEqual(wheel, { url: 'https://files.example/cbor2-5.9.0.whl', sha256: 'hash-5.9.0', version: '5.9.0' })
  })
})
