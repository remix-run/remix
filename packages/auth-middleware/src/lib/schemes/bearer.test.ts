import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { RequestContext } from '@remix-run/fetch-router'

import { createBearerTokenAuthScheme } from './bearer.ts'

function createContext(headers?: HeadersInit): RequestContext {
  return new RequestContext(new Request('https://remix.run/private', { headers }))
}

describe('createBearerTokenAuthScheme', () => {
  it('authenticates valid bearer tokens case-insensitively', async () => {
    let observedToken = ''
    let observedContext: RequestContext | undefined

    let scheme = createBearerTokenAuthScheme({
      async verify(token, context) {
        observedToken = token
        observedContext = context
        return { id: 'u1' }
      },
    })

    assert.equal(scheme.name, 'bearer')

    let context = createContext({ Authorization: 'bearer   abc123' })
    let result = await scheme.authenticate(context)

    assert.deepEqual(result, {
      status: 'success',
      identity: { id: 'u1' },
    })
    assert.equal(observedToken, 'abc123')
    assert.equal(observedContext, context)
  })

  it('skips when the auth header is missing or uses another scheme', async () => {
    let scheme = createBearerTokenAuthScheme({
      verify() {
        return { id: 'u1' }
      },
    })

    assert.equal(await scheme.authenticate(createContext()), undefined)
    assert.equal(await scheme.authenticate(createContext({ Authorization: 'Basic abc123' })), null)
  })

  it('fails when the auth header format is malformed', async () => {
    let scheme = createBearerTokenAuthScheme({
      verify() {
        return { id: 'u1' }
      },
    })

    let result = await scheme.authenticate(createContext({ Authorization: 'Bearer' }))

    assert.deepEqual(result, {
      status: 'failure',
      code: 'invalid_credentials',
      message: 'Authorization header is malformed',
      challenge: 'Bearer',
    })
  })

  it('fails when token verification fails', async () => {
    let scheme = createBearerTokenAuthScheme({
      verify() {
        return null
      },
    })

    let result = await scheme.authenticate(createContext({ Authorization: 'Bearer bad-token' }))

    assert.deepEqual(result, {
      status: 'failure',
      code: 'invalid_credentials',
      message: 'Invalid credentials',
      challenge: 'Bearer',
    })
  })

  it('supports custom name, headerName, scheme, and challenge', async () => {
    let scheme = createBearerTokenAuthScheme({
      name: 'token-auth',
      headerName: 'X-Auth',
      scheme: 'Token',
      challenge: 'Token realm="internal"',
      verify(token) {
        return token === 'good' ? { id: 'u2' } : null
      },
    })

    assert.equal(scheme.name, 'token-auth')
    assert.deepEqual(await scheme.authenticate(createContext({ 'X-Auth': 'Token good' })), {
      status: 'success',
      identity: { id: 'u2' },
    })
    assert.equal(await scheme.authenticate(createContext({ 'X-Auth': 'Bearer good' })), null)
    assert.deepEqual(await scheme.authenticate(createContext({ 'X-Auth': 'Token bad' })), {
      status: 'failure',
      code: 'invalid_credentials',
      message: 'Invalid credentials',
      challenge: 'Token realm="internal"',
    })
    assert.deepEqual(await scheme.authenticate(createContext({ 'X-Auth': 'Token' })), {
      status: 'failure',
      code: 'invalid_credentials',
      message: 'X-Auth header is malformed',
      challenge: 'Token realm="internal"',
    })

    let defaultChallengeScheme = createBearerTokenAuthScheme({
      scheme: 'Token',
      verify() {
        return null
      },
    })

    assert.deepEqual(
      await defaultChallengeScheme.authenticate(createContext({ Authorization: 'Token bad' })),
      {
        status: 'failure',
        code: 'invalid_credentials',
        message: 'Invalid credentials',
        challenge: 'Token',
      },
    )
  })
})
