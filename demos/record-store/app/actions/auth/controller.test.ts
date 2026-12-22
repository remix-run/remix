import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import {
  assertContains,
  createTestRouter,
  getSessionCookie,
  requestWithSession,
} from '../../../test/helpers.ts'

const router = await createTestRouter()

describe('auth handlers', () => {
  it('POST /login with valid credentials sets session cookie and redirects', async () => {
    let response = await router.fetch('https://remix.run/login', {
      method: 'POST',
      body: new URLSearchParams({
        email: 'admin@recordstore.com',
        password: 'admin123',
      }),
      redirect: 'manual',
    })

    assert.equal(response.status, 302)
    assert.equal(response.headers.get('Location'), '/account')

    let sessionId = getSessionCookie(response)
    assert.ok(sessionId, 'Expected session cookie to be set')
  })

  it('POST /login does not treat wildcard characters as email matches', async () => {
    let response = await router.fetch('https://remix.run/login', {
      method: 'POST',
      body: new URLSearchParams({
        email: '%@recordstore.com',
        password: 'admin123',
      }),
      redirect: 'manual',
    })

    assert.equal(response.status, 400)

    let html = await response.text()
    assertContains(html, 'Invalid email or password')
    assertContains(html, 'value="%@recordstore.com"')
  })

  it('POST /login with an invalid shape returns field errors and native constraints', async () => {
    let response = await router.fetch('https://remix.run/login', {
      method: 'POST',
      body: new URLSearchParams({
        email: 'not-an-email',
      }),
    })

    assert.equal(response.status, 400)

    let html = await response.text()
    let emailInput = html.match(/<input\b[^>]*name="email"[^>]*>/)?.[0]
    assert.ok(emailInput, 'Expected an email input')
    assertContains(emailInput, 'type="email"')
    assert.ok(/\brequired(?:\s|>|=)/.test(emailInput), 'Expected a required email input')
    assertContains(html, 'value="not-an-email"')
    assertContains(html, 'aria-invalid="true"')
    assert.ok(/aria-describedby="[^"]+-error-email"/.test(html))

    let emailError = html.match(/<p\b[^>]*\bid="[^"]+-error-email"[^>]*>/)?.[0]
    assert.ok(emailError, 'Expected an email error element')
    assertContains(emailError, 'role="alert"')

    let passwordError = html.match(/<p\b[^>]*\bid="[^"]+-error-password"[^>]*>/)?.[0]
    assert.ok(passwordError, 'Expected a password error element')
    assertContains(passwordError, 'role="alert"')
  })

  it('POST /register creates new user and sets session', async () => {
    let response = await router.fetch('https://remix.run/register', {
      method: 'POST',
      body: new URLSearchParams({
        name: 'New User',
        email: 'newuser@example.com',
        password: 'password123',
      }),
      redirect: 'manual',
    })

    assert.equal(response.status, 302)
    assert.equal(response.headers.get('Location'), '/account')

    let sessionId = getSessionCookie(response)
    assert.ok(sessionId, 'Expected session cookie to be set')

    let accountResponse = await router.fetch(
      requestWithSession('https://remix.run/account', sessionId),
    )
    assert.equal(accountResponse.status, 200)
    assertContains(await accountResponse.text(), 'New User')
  })

  it('successful login with returnTo redirects to original destination', async () => {
    let response = await router.fetch(
      'https://remix.run/login?returnTo=' + encodeURIComponent('/checkout'),
      {
        method: 'POST',
        body: new URLSearchParams({
          email: 'customer@example.com',
          password: 'password123',
        }),
        redirect: 'manual',
      },
    )

    assert.equal(response.status, 302)
    assert.equal(response.headers.get('Location'), '/checkout')

    let sessionId = getSessionCookie(response)
    assert.ok(sessionId, 'Expected session cookie to be set')
  })

  it('failed login with returnTo preserves returnTo parameter', async () => {
    let response = await router.fetch(
      'https://remix.run/login?returnTo=' + encodeURIComponent('/checkout'),
      {
        method: 'POST',
        body: new URLSearchParams({
          email: 'wrong@example.com',
          password: 'wrongpassword',
        }),
        redirect: 'manual',
      },
    )

    assert.equal(response.status, 400)
    assert.equal(response.headers.get('Location'), null)

    let html = await response.text()
    assertContains(html, 'Invalid email or password')
    assertContains(html, 'action="/login?returnTo=' + encodeURIComponent('/checkout') + '"')
  })

  it('POST /reset-password with mismatched passwords redirects back with error', async () => {
    // First, request a password reset to get a token
    let forgotPasswordResponse = await router.fetch('https://remix.run/forgot-password', {
      method: 'POST',
      body: new URLSearchParams({
        email: 'customer@example.com',
      }),
    })

    let html = await forgotPasswordResponse.text()
    // Extract token from the reset link in the demo response
    let tokenMatch = html.match(/\/reset-password\/([^"]+)/)
    assert.ok(tokenMatch, 'Expected to find reset token in response')
    let token = tokenMatch[1]

    // Try to reset password with mismatched passwords
    let response = await router.fetch(`https://remix.run/reset-password/${token}`, {
      method: 'POST',
      body: new URLSearchParams({
        password: 'newpassword123',
        confirmPassword: 'differentpassword',
      }),
      redirect: 'manual',
    })

    assert.equal(response.status, 302)
    assert.equal(response.headers.get('Location'), `/reset-password/${token}`)

    // Follow redirect to see the error message
    let sessionCookie = getSessionCookie(response)
    assert.ok(sessionCookie)
    let followUpResponse = await router.fetch(
      requestWithSession(`https://remix.run/reset-password/${token}`, sessionCookie),
    )

    let errorHtml = await followUpResponse.text()
    assertContains(errorHtml, 'Passwords do not match')
  })

  it('POST /reset-password with invalid token redirects back with error', async () => {
    let invalidToken = 'invalid-token-12345'

    let response = await router.fetch(`https://remix.run/reset-password/${invalidToken}`, {
      method: 'POST',
      body: new URLSearchParams({
        password: 'newpassword123',
        confirmPassword: 'newpassword123',
      }),
      redirect: 'manual',
    })

    assert.equal(response.status, 302)
    assert.equal(response.headers.get('Location'), `/reset-password/${invalidToken}`)

    // Follow redirect to see the error message
    let sessionCookie = getSessionCookie(response)
    assert.ok(sessionCookie)
    let followUpResponse = await router.fetch(
      requestWithSession(`https://remix.run/reset-password/${invalidToken}`, sessionCookie),
    )

    let errorHtml = await followUpResponse.text()
    assertContains(errorHtml, 'Invalid or expired reset token')
  })
})
