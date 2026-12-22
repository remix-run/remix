import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createRedirectResponse } from './redirect.ts'

describe('createRedirectResponse()', () => {
  it('creates a redirect with default 302 status', () => {
    let response = createRedirectResponse('/home')

    assert.equal(response.status, 302)
    assert.equal(response.headers.get('Location'), '/home')
    assert.equal(response.body, null)
  })

  it('creates a redirect with custom status code', () => {
    let response = createRedirectResponse('/login', 301)

    assert.equal(response.status, 301)
    assert.equal(response.headers.get('Location'), '/login')
    assert.equal(response.body, null)
  })

  it('accepts ResponseInit object as second parameter', () => {
    let response = createRedirectResponse('/dashboard', {
      status: 307,
      statusText: 'Temporary Redirect',
      headers: { 'X-Redirect-Reason': 'authentication' },
    })

    assert.equal(response.status, 307)
    assert.equal(response.statusText, 'Temporary Redirect')
    assert.equal(response.headers.get('Location'), '/dashboard')
    assert.equal(response.headers.get('X-Redirect-Reason'), 'authentication')
    assert.equal(response.body, null)
  })

  it('handles relative URLs', () => {
    let response = createRedirectResponse('../parent', 303)

    assert.equal(response.status, 303)
    assert.equal(response.headers.get('Location'), '../parent')
  })

  it('allows overriding Location header', () => {
    let response = createRedirectResponse('/default', {
      headers: { Location: '/override' },
    })

    assert.equal(response.status, 302)
    assert.equal(response.headers.get('Location'), '/override')
  })

  it('allows overriding Location header with Headers object', () => {
    let headers = new Headers()
    headers.set('Location', '/custom-location')
    headers.set('X-Custom', 'value')

    let response = createRedirectResponse('/default', { headers })

    assert.equal(response.status, 302)
    assert.equal(response.headers.get('Location'), '/custom-location')
    assert.equal(response.headers.get('X-Custom'), 'value')
  })

  it('accepts a URL object', () => {
    let response = createRedirectResponse(new URL('https://example.com/login'), 301)
    assert.equal(response.status, 301)
    assert.equal(response.headers.get('Location'), 'https://example.com/login')
  })
})
