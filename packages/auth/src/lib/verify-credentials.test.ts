import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createRouter } from '@remix-run/fetch-router'
import type { RequestContext } from '@remix-run/fetch-router'
import { formData } from '@remix-run/form-data-middleware'

import { createCredentialsAuthProvider } from './providers/credentials.ts'
import { verifyCredentials } from './verify-credentials.ts'

function getFormData(context: RequestContext): FormData {
  let formData = context.get(FormData)
  if (formData == null) {
    throw new Error('FormData not found in request context')
  }

  return formData
}

describe('verifyCredentials()', () => {
  it('returns the authenticated result when credentials are valid', async () => {
    let provider = createCredentialsAuthProvider({
      parse(context) {
        let formData = getFormData(context)
        return {
          email: String(formData.get('email') ?? ''),
          password: String(formData.get('password') ?? ''),
        }
      },
      verify(input) {
        if (input.email === 'mj@example.com' && input.password === 'secret') {
          return { id: 'u1' }
        }

        return null
      },
    })
    let router = createRouter()

    router.post('/login', {
      middleware: [formData()],
      async handler(context) {
        let result = await verifyCredentials(provider, context)
        return Response.json(result)
      },
    })

    let response = await router.fetch(
      new Request('https://app.example.com/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          email: 'mj@example.com',
          password: 'secret',
        }),
      }),
    )

    assert.deepEqual(await response.json(), {
      id: 'u1',
    })
  })

  it('returns null when credentials are rejected', async () => {
    let provider = createCredentialsAuthProvider({
      parse(context) {
        let formData = getFormData(context)
        return {
          email: String(formData.get('email') ?? ''),
          password: String(formData.get('password') ?? ''),
        }
      },
      verify() {
        return null
      },
    })
    let router = createRouter()

    router.post('/login', {
      middleware: [formData()],
      async handler(context) {
        let result = await verifyCredentials(provider, context)
        return Response.json({ result })
      },
    })

    let response = await router.fetch(
      new Request('https://app.example.com/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          email: 'mj@example.com',
          password: 'wrong',
        }),
      }),
    )

    assert.deepEqual(await response.json(), {
      result: null,
    })
  })

  it('rethrows unexpected parse or verify errors', async () => {
    let verifyCalled = false
    let parseErrorProvider = createCredentialsAuthProvider({
      parse() {
        throw new Error('parse failed')
      },
      verify() {
        verifyCalled = true
        return { id: 'u1' }
      },
    })
    let verifyErrorProvider = createCredentialsAuthProvider({
      parse() {
        return { email: 'mj@example.com' }
      },
      verify() {
        throw new Error('verify failed')
      },
    })
    let router = createRouter()
    router.post('/parse-error', async (context) =>
      Response.json(await verifyCredentials(parseErrorProvider, context)),
    )
    router.post('/verify-error', async (context) =>
      Response.json(await verifyCredentials(verifyErrorProvider, context)),
    )

    await assert.rejects(
      () => router.fetch('https://app.example.com/parse-error', { method: 'POST' }),
      new Error('parse failed'),
    )
    assert.equal(verifyCalled, false)

    await assert.rejects(
      () => router.fetch('https://app.example.com/verify-error', { method: 'POST' }),
      new Error('verify failed'),
    )
  })
})
