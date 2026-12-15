import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { RequestContext } from '@remix-run/fetch-router'

import { createAPIAuthScheme } from './api-key.ts'

function createContext(headers?: HeadersInit): RequestContext {
  return new RequestContext(new Request('https://remix.run/private', { headers }))
}

describe('createAPIAuthScheme', () => {
  it('authenticates valid API keys and trims whitespace', async () => {
    let seenKey = ''
    let seenContext: RequestContext | undefined

    let scheme = createAPIAuthScheme({
      verify(key, context) {
        seenKey = key
        seenContext = context
        return { id: 'service-1' }
      },
    })

    assert.equal(scheme.name, 'api-key')

    let context = createContext({ 'X-Api-Key': '  k_live_123  ' })
    let result = await scheme.authenticate(context)

    assert.deepEqual(result, {
      status: 'success',
      identity: { id: 'service-1' },
    })
    assert.equal(seenKey, 'k_live_123')
    assert.equal(seenContext, context)
  })

  it('skips when API key header is missing', async () => {
    let scheme = createAPIAuthScheme({
      verify() {
        return { id: 'service-1' }
      },
    })

    assert.equal(await scheme.authenticate(createContext()), undefined)
  })

  it('fails when API key header is empty', async () => {
    let scheme = createAPIAuthScheme({
      verify() {
        return { id: 'service-1' }
      },
    })

    let result = await scheme.authenticate(createContext({ 'X-Api-Key': '   ' }))

    assert.deepEqual(result, {
      status: 'failure',
      code: 'missing_credentials',
      message: 'X-Api-Key header is empty',
    })
  })

  it('fails when key verification fails', async () => {
    let scheme = createAPIAuthScheme({
      verify() {
        return null
      },
    })

    let result = await scheme.authenticate(createContext({ 'X-Api-Key': 'bad-key' }))

    assert.deepEqual(result, {
      status: 'failure',
      code: 'invalid_credentials',
      message: 'Invalid credentials',
    })
  })

  it('supports custom name and headerName', async () => {
    let scheme = createAPIAuthScheme({
      name: 'service-key',
      headerName: 'X-Service-Key',
      verify(key) {
        return key === 'svc_123' ? { id: 'service-123' } : null
      },
    })

    assert.equal(scheme.name, 'service-key')
    assert.deepEqual(await scheme.authenticate(createContext({ 'X-Service-Key': 'svc_123' })), {
      status: 'success',
      identity: { id: 'service-123' },
    })
    assert.equal(await scheme.authenticate(createContext({ 'X-Api-Key': 'svc_123' })), undefined)
    assert.deepEqual(await scheme.authenticate(createContext({ 'X-Service-Key': '' })), {
      status: 'failure',
      code: 'missing_credentials',
      message: 'X-Service-Key header is empty',
    })
  })
})
