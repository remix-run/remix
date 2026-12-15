import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createRouter } from '@remix-run/fetch-router'

import { Auth, auth, type AuthScheme, type AuthState } from './auth.ts'

async function runAuth(schemes: AuthScheme[]) {
  let direct: AuthState | undefined
  let keyed: AuthState | undefined

  let router = createRouter({
    middleware: [auth({ schemes })],
  })

  router.get('/', (context) => {
    direct = context.auth
    keyed = context.get(Auth)
    return new Response('OK')
  })

  let response = await router.fetch('https://remix.run/')

  return { response, direct, keyed }
}

describe('auth middleware', () => {
  it('throws when no schemes are configured', () => {
    assert.throws(
      () => auth({ schemes: [] }),
      new Error('auth() requires at least one authentication scheme'),
    )
  })

  it('authenticates with the first successful scheme and exposes auth on context', async () => {
    let callLog: string[] = []

    let { response, direct, keyed } = await runAuth([
      {
        name: 'bearer',
        authenticate() {
          callLog.push('bearer')
          return {
            status: 'success',
            identity: { id: 1 },
          }
        },
      },
      {
        name: 'api-key',
        authenticate() {
          callLog.push('api-key')
          return {
            status: 'success',
            identity: { id: 2 },
          }
        },
      },
    ])

    let expected = {
      ok: true,
      identity: { id: 1 },
      method: 'bearer',
    }

    assert.equal(response.status, 200)
    assert.equal(direct, keyed)
    assert.deepEqual(direct, expected)
    assert.deepEqual(callLog, ['bearer'])
  })

  it('continues through null and undefined skip results until a scheme succeeds', async () => {
    let callLog: string[] = []

    let { response, direct, keyed } = await runAuth([
      {
        name: 'bearer',
        authenticate() {
          callLog.push('bearer')
          return null
        },
      },
      {
        name: 'custom',
        authenticate() {
          callLog.push('custom')
        },
      },
      {
        name: 'api-key',
        async authenticate() {
          callLog.push('api-key')
          return {
            status: 'success',
            identity: { id: 123 },
          }
        },
      },
    ])

    assert.equal(response.status, 200)
    assert.equal(direct, keyed)
    assert.deepEqual(direct, {
      ok: true,
      identity: { id: 123 },
      method: 'api-key',
    })
    assert.deepEqual(callLog, ['bearer', 'custom', 'api-key'])
  })

  it('sets unauthenticated state without error when all schemes skip', async () => {
    let { response, direct, keyed } = await runAuth([
      {
        name: 'bearer',
        authenticate() {
          return null
        },
      },
      {
        name: 'api-key',
        authenticate() {
          return
        },
      },
    ])

    assert.equal(response.status, 200)
    assert.equal(direct, keyed)
    assert.deepEqual(direct, { ok: false })
  })

  it('rejects invalid scheme results', async () => {
    await assert.rejects(async () => {
      await runAuth([
        {
          name: 'legacy',
          authenticate() {
            return { status: 'skip' } as any
          },
        },
      ])
    }, new Error("Invalid result from \"legacy\" auth scheme. Return null/undefined to skip, or a { status: 'success' | 'failure' } object."))
  })

  it('stops on failure and records auth error details', async () => {
    let callLog: string[] = []

    let { response, direct, keyed } = await runAuth([
      {
        name: 'bearer',
        authenticate() {
          callLog.push('bearer')
          return {
            status: 'failure',
            code: 'invalid_credentials',
            message: 'Token is invalid',
            challenge: 'Bearer realm="api"',
          }
        },
      },
      {
        name: 'api-key',
        authenticate() {
          callLog.push('api-key')
          return { status: 'success', identity: { id: 1 } }
        },
      },
    ])

    assert.equal(response.status, 200)
    assert.equal(direct, keyed)
    assert.deepEqual(direct, {
      ok: false,
      error: {
        method: 'bearer',
        code: 'invalid_credentials',
        message: 'Token is invalid',
        challenge: 'Bearer realm="api"',
      },
    })
    assert.deepEqual(callLog, ['bearer'])
  })

  it('uses default failure code and message when failure payload is empty', async () => {
    let { response, direct, keyed } = await runAuth([
      {
        name: 'bearer',
        authenticate() {
          return { status: 'failure' }
        },
      },
    ])

    assert.equal(response.status, 200)
    assert.equal(direct, keyed)
    assert.deepEqual(direct, {
      ok: false,
      error: {
        method: 'bearer',
        code: 'invalid_credentials',
        message: 'Invalid credentials',
        challenge: undefined,
      },
    })
  })

  it('bubbles thrown errors from schemes', async () => {
    await assert.rejects(async () => {
      await runAuth([
        {
          name: 'bearer',
          authenticate() {
            throw new Error('Verifier failed')
          },
        },
      ])
    }, new Error('Verifier failed'))
  })
})
