import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import type { OAuthProvider } from '../provider.ts'
import { getOAuthProviderRuntime } from '../provider.ts'
import { mockFetch } from '../test-utils.ts'
import { createOAuthTransaction } from '../utils.ts'
import { createMicrosoftAuthProvider } from './microsoft.ts'
import { createOIDCAuthProvider } from './oidc.ts'

const options = {
  issuer: 'https://issuer.example.com',
  clientId: 'client-id',
  clientSecret: 'client-secret',
  redirectUri: 'https://app.example.com/callback',
}
const metadata = {
  issuer: options.issuer,
  authorization_endpoint: 'https://login.example.com/authorize',
  token_endpoint: 'https://tokens.example.com/token',
  userinfo_endpoint: 'https://profiles.example.com/userinfo',
}

async function authorize(provider: OAuthProvider<unknown> = createOIDCAuthProvider(options)) {
  return getOAuthProviderRuntime(provider).createAuthorizationURL(
    createOAuthTransaction(provider.name),
  )
}

describe('OIDC provider metadata', () => {
  it('retries discovery on the next login after a metadata error', async () => {
    let requests = 0
    let provider = createOIDCAuthProvider(options)
    let restore = mockFetch(() =>
      Response.json({
        ...metadata,
        issuer: ++requests === 1 ? 'https://other.example.com' : options.issuer,
      }),
    )
    try {
      await assert.rejects(() => authorize(provider), /issuer/)
      assert.equal((await authorize(provider)).origin, 'https://login.example.com')
      assert.equal(requests, 2)
    } finally {
      restore()
    }
  })

  it('reports a configuration error for an inconsistent custom discovery document', async () => {
    let restore = mockFetch(() =>
      Response.json({ ...metadata, issuer: 'https://other.example.com' }),
    )
    try {
      await assert.rejects(
        () =>
          authorize(
            createOIDCAuthProvider({
              ...options,
              discoveryUrl: 'https://metadata.example.com/config',
            }),
          ),
        /issuer/,
      )
    } finally {
      restore()
    }
  })

  it('accepts discovery for a root URL issuer when metadata omits the trailing slash', async () => {
    let provider = createOIDCAuthProvider({ ...options, issuer: new URL(options.issuer) })
    let restore = mockFetch(() => Response.json(metadata))
    try {
      assert.equal((await authorize(provider)).origin, 'https://login.example.com')
    } finally {
      restore()
    }
  })

  it('accepts an equivalent origin for a URL issuer with the same path', async () => {
    let issuer = 'HTTPS://ISSUER.EXAMPLE.COM:443/tenant'
    let provider = createOIDCAuthProvider({ ...options, issuer: new URL(issuer) })
    let restore = mockFetch(() => Response.json({ ...metadata, issuer }))
    try {
      assert.equal((await authorize(provider)).origin, 'https://login.example.com')
    } finally {
      restore()
    }
  })

  it('preserves trailing slashes in string issuer identifiers', async () => {
    await assert.rejects(
      () =>
        authorize(
          createOIDCAuthProvider({
            ...options,
            issuer: `${options.issuer}/`,
            metadata,
          }),
        ),
      /issuer/,
    )
  })

  it('preserves trailing slashes in URL issuer paths', async () => {
    let issuer = `${options.issuer}/tenant`
    await assert.rejects(
      () =>
        authorize(
          createOIDCAuthProvider({
            ...options,
            issuer: new URL(`${issuer}/`),
            metadata: { ...metadata, issuer },
          }),
        ),
      /issuer/,
    )
  })

  it('compares issuer paths as written in the metadata', async () => {
    await assert.rejects(
      () =>
        authorize(
          createOIDCAuthProvider({
            ...options,
            issuer: new URL(`${options.issuer}/tenant`),
            metadata: { ...metadata, issuer: `${options.issuer}/other/../tenant` },
          }),
        ),
      /issuer/,
    )
  })

  it('accepts provider endpoints on separate origins', async () => {
    let url = await authorize(createOIDCAuthProvider({ ...options, metadata }))
    assert.equal(url.origin, 'https://login.example.com')
  })

  it('allows fetch to follow discovery redirects', async () => {
    let restore = mockFetch((input, init) => {
      assert.equal(new Request(input, init).redirect, 'follow')
      return Response.json(metadata)
    })
    try {
      await authorize()
    } finally {
      restore()
    }
  })

  it('accepts the Microsoft common issuer template', async () => {
    let provider = createMicrosoftAuthProvider({
      ...options,
      metadata: { ...metadata, issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0' },
    })
    assert.equal((await authorize(provider)).origin, 'https://login.example.com')
  })

  it('reports a configuration error for inconsistent Microsoft common metadata', async () => {
    let provider = createMicrosoftAuthProvider({ ...options, metadata })
    await assert.rejects(() => authorize(provider), /issuer/)
  })

  it('accepts Microsoft consumers canonical issuer', async () => {
    let provider = createMicrosoftAuthProvider({
      ...options,
      tenant: 'consumers',
      metadata: {
        ...metadata,
        issuer: 'https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0',
      },
    })
    await authorize(provider)
  })

  it('reports inconsistent metadata for a Microsoft tenant GUID', async () => {
    let provider = createMicrosoftAuthProvider({
      ...options,
      tenant: '72f988bf-86f1-41af-91ab-2d7cd011db47',
      metadata: {
        ...metadata,
        issuer: 'https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0',
      },
    })
    await assert.rejects(() => authorize(provider), /issuer/)
  })

  it('uses inline metadata for a Microsoft tenant domain without discovery', async () => {
    let provider = createMicrosoftAuthProvider({
      ...options,
      tenant: 'example.onmicrosoft.com',
      metadata: {
        ...metadata,
        issuer: 'https://login.microsoftonline.com/example.onmicrosoft.com/v2.0',
      },
    })
    let restore = mockFetch(() => {
      throw new Error('Inline metadata should not trigger discovery.')
    })
    try {
      assert.equal((await authorize(provider)).origin, 'https://login.example.com')
    } finally {
      restore()
    }
  })

  it('loads metadata from a custom discovery URL for a Microsoft tenant domain', async () => {
    let discoveryUrl = 'https://metadata.example.com/microsoft.json'
    let provider = createMicrosoftAuthProvider({
      ...options,
      tenant: 'example.onmicrosoft.com',
      discoveryUrl,
    })
    let restore = mockFetch((input) => {
      assert.equal(String(input), discoveryUrl)
      return Response.json({
        ...metadata,
        issuer: 'https://login.microsoftonline.com/example.onmicrosoft.com/v2.0',
      })
    })
    try {
      assert.equal((await authorize(provider)).origin, 'https://login.example.com')
    } finally {
      restore()
    }
  })

  it('reports an invalid Microsoft tenant option', () => {
    assert.throws(
      () => createMicrosoftAuthProvider({ ...options, tenant: '..' }),
      /Invalid Microsoft tenant/,
    )
  })

  it('reports a metadata error for default Microsoft tenant-domain discovery', async () => {
    let provider = createMicrosoftAuthProvider({ ...options, tenant: 'example.onmicrosoft.com' })
    let restore = mockFetch(() => Response.json(metadata))
    try {
      await assert.rejects(() => authorize(provider), /issuer/)
    } finally {
      restore()
    }
  })

  it('uses default Microsoft discovery for a non-enumerable override', async () => {
    let providerOptions = { ...options, tenant: 'example.onmicrosoft.com' }
    Object.defineProperty(providerOptions, 'discoveryUrl', {
      value: 'https://metadata.example.com/microsoft.json',
    })
    let provider = createMicrosoftAuthProvider(providerOptions)
    let restore = mockFetch((input) => {
      assert.equal(
        String(input),
        'https://login.microsoftonline.com/example.onmicrosoft.com/v2.0/.well-known/openid-configuration',
      )
      return Response.json(metadata)
    })
    try {
      await assert.rejects(() => authorize(provider), /did not match the configured issuer/)
    } finally {
      restore()
    }
  })

  it('accepts a canonical GUID issuer from Microsoft tenant-domain discovery', async () => {
    let provider = createMicrosoftAuthProvider({ ...options, tenant: 'example.onmicrosoft.com' })
    let restore = mockFetch((input) => {
      assert.equal(
        String(input),
        'https://login.microsoftonline.com/example.onmicrosoft.com/v2.0/.well-known/openid-configuration',
      )
      return Response.json({
        ...metadata,
        issuer: 'https://login.microsoftonline.com/72f988bf-86f1-41af-91ab-2d7cd011db47/v2.0',
      })
    })
    try {
      await authorize(provider)
    } finally {
      restore()
    }
  })
})
