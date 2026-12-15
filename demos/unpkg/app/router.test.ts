import * as assert from 'remix/assert'
import { after, before, describe, it } from 'remix/test'

import {
  installFetchMock,
  restoreFetchMock,
  addFetchHandler,
  createNpmRegistryMock,
} from '../test/mock-fetch.ts'
import { router } from './router.ts'

before(() => {
  installFetchMock()
  addFetchHandler(
    createNpmRegistryMock({
      'is-number': {
        metadata: 'is-number-metadata.json',
        tarballs: {
          '7.0.0': 'is-number-7.0.0.tgz',
        },
      },
    }),
  )
})

after(() => {
  restoreFetchMock()
})

describe('router', () => {
  it('renders the home page with example links', async () => {
    let response = await router.fetch(new Request('http://localhost/'))
    let text = await response.text()

    assert.equal(response.status, 200)
    assert.match(response.headers.get('Content-Type') ?? '', /^text\/html/)
    assert.ok(text.includes('<html'))
    assert.ok(text.includes('UNPKG'))
    assert.ok(text.includes('@remix-run/cookie'))
    assert.ok(text.includes('/react'))
  })

  it('returns 405 for non-GET requests', async () => {
    let response = await router.fetch(new Request('http://localhost/', { method: 'POST' }))

    assert.equal(response.status, 405)
    assert.equal(response.headers.get('Allow'), 'GET, HEAD')
  })

  describe('browse route', () => {
    it('returns 404 for invalid package paths and non-existent packages', async () => {
      let [invalidResponse, missingResponse] = await Promise.all([
        router.fetch(new Request('http://localhost/@@invalid')),
        router.fetch(new Request('http://localhost/non-existent-package')),
      ])

      assert.equal(invalidResponse.status, 404)
      assert.ok((await invalidResponse.text()).includes('Invalid path'))
      assert.equal(missingResponse.status, 404)
      assert.ok((await missingResponse.text()).includes('not found'))
    })

    it('renders the directory listing without redirecting for a fully resolved version', async () => {
      let response = await router.fetch(new Request('http://localhost/is-number@7.0.0'))
      let text = await response.text()

      assert.equal(response.status, 200)
      assert.match(response.headers.get('Content-Type') ?? '', /^text\/html/)
      assert.ok(text.includes('is-number'))
      assert.ok(text.includes('package.json'))
      assert.ok(text.includes('index.js'))
    })

    it('renders HTML-escaped file contents for a valid file path', async () => {
      let response = await router.fetch(
        new Request('http://localhost/is-number@7.0.0/package.json'),
      )
      let text = await response.text()

      assert.equal(response.status, 200)
      assert.ok(text.includes('&quot;name&quot;'))
      assert.ok(text.includes('is-number'))
    })
  })

  describe('version redirects', () => {
    it('redirects unversioned packages and dist-tags to the resolved version', async () => {
      await assertRedirect('/is-number', '/is-number@7.0.0')
      await assertRedirect('/is-number@latest', '/is-number@7.0.0')
    })

    it('redirects partial versions, semver ranges, and URL-encoded ranges', async () => {
      await assertRedirect('/is-number@1', '/is-number@1.1.2')
      await assertRedirect('/is-number@2.0', '/is-number@2.0.2')
      await assertRedirect('/is-number@^1.0.0', '/is-number@1.1.2')
      await assertRedirect('/is-number@~1.1.0', '/is-number@1.1.2')
      await assertRedirect('/is-number@%5E2.0.0', '/is-number@2.1.0')
      await assertRedirect('/is-number@%7E2.0.0', '/is-number@2.0.2')
      await assertRedirect('/is-number@>=1.0.0 <2.0.0', '/is-number@1.1.2')
    })

    it('preserves file paths when redirecting', async () => {
      await assertRedirect('/is-number@^7/package.json', '/is-number@7.0.0/package.json')
    })
  })
})

async function assertRedirect(path: string, expectedLocation: string): Promise<void> {
  let response = await router.fetch(new Request(`http://localhost${path}`))
  assert.equal(response.status, 302)
  assert.equal(response.headers.get('Location'), expectedLocation)
}
