import { SetCookie } from '@remix-run/headers/set-cookie'

import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createCookie } from './cookie.ts'

function getCookieFromSetCookie(setCookie: string): string {
  let header = new SetCookie(setCookie)
  return header.name + '=' + header.value
}

describe('Cookie', () => {
  it('leaves secure undefined when it is not configured', async () => {
    let cookie = createCookie('my-cookie')
    assert.equal(cookie.secure, undefined)
    assert.equal(new SetCookie(await cookie.serialize('value')).secure, undefined)
    assert.equal(createCookie('my-cookie', { secure: true }).secure, true)
    assert.equal(createCookie('my-cookie', { secure: false }).secure, false)
  })

  it('leaves httpOnly undefined by default and preserves explicit values', () => {
    assert.equal(createCookie('my-cookie').httpOnly, undefined)
    assert.equal(createCookie('my-cookie', { httpOnly: true }).httpOnly, true)
    assert.equal(createCookie('my-cookie', { httpOnly: false }).httpOnly, false)
  })

  it('defaults path to /', async () => {
    let cookie = createCookie('my-cookie')
    assert.equal(cookie.path, '/')
    let header = new SetCookie(await cookie.serialize('hello world'))
    assert.equal(header.path, '/')
  })

  it('defaults sameSite to Lax', async () => {
    let cookie = createCookie('my-cookie')
    assert.equal(cookie.sameSite, 'Lax')
    let header = new SetCookie(await cookie.serialize('hello world'))
    assert.equal(header.sameSite, 'Lax')
  })

  it('normalizes lowercase sameSite values', async () => {
    let cookie = createCookie('my-cookie', { sameSite: 'lax' })
    assert.equal(cookie.sameSite, 'Lax')
    assert.equal(new SetCookie(await cookie.serialize('hello world')).sameSite, 'Lax')

    cookie = createCookie('my-cookie', { sameSite: 'strict' })
    assert.equal(cookie.sameSite, 'Strict')
    assert.equal(new SetCookie(await cookie.serialize('hello world')).sameSite, 'Strict')

    cookie = createCookie('my-cookie', { sameSite: 'none', secure: true })
    assert.equal(cookie.sameSite, 'None')
    assert.equal(new SetCookie(await cookie.serialize('hello world')).sameSite, 'None')
  })

  it('exposes sameSite values compatible with SetCookie', () => {
    let cookie = createCookie('my-cookie', { sameSite: 'Lax' })
    let header = new SetCookie({ name: cookie.name, value: 'value' })
    header.sameSite = cookie.sameSite
    assert.equal(header.toString(), 'my-cookie=value; SameSite=Lax')
  })

  it('defaults partitioned to false and forces secure when partitioned is true', async () => {
    assert.equal(createCookie('my-cookie').partitioned, false)

    let cookie = createCookie('my-cookie', { partitioned: true })
    assert.equal(cookie.partitioned, true)
    assert.equal(cookie.secure, true)

    let header = new SetCookie(await cookie.serialize('hello'))
    assert.equal(header.partitioned, true)
    assert.equal(header.secure, true)

    let forcedSecure = createCookie('my-cookie', { partitioned: true, secure: false })
    assert.equal(forcedSecure.secure, true)
  })

  it('reports whether the cookie is signed', () => {
    assert.equal(createCookie('my-cookie').signed, false)
    assert.equal(createCookie('my-cookie', { secrets: undefined }).signed, false)
    assert.equal(createCookie('my-cookie', { secrets: [] }).signed, false)
    assert.equal(createCookie('my-cookie', { secrets: ['secret1'] }).signed, true)
  })

  it('applies cookie properties configured in the constructor', async () => {
    let expires = new Date('2030-01-01T00:00:00.000Z')
    let cookie = createCookie('my-cookie', {
      domain: 'remix.run',
      expires,
      path: '/about',
      maxAge: 3600,
      sameSite: 'None',
      secure: true,
      httpOnly: true,
      partitioned: true,
    })

    assert.equal(cookie.name, 'my-cookie')
    assert.equal(cookie.domain, 'remix.run')
    assert.equal(cookie.expires, expires)
    assert.equal(cookie.path, '/about')
    assert.equal(cookie.maxAge, 3600)
    assert.equal(cookie.sameSite, 'None')
    assert.equal(cookie.secure, true)
    assert.equal(cookie.httpOnly, true)
    assert.equal(cookie.partitioned, true)

    let header = new SetCookie(await cookie.serialize('hello world'))
    assert.equal(header.domain, 'remix.run')
    assert.equal(header.expires?.toUTCString(), 'Tue, 01 Jan 2030 00:00:00 GMT')
    assert.equal(header.path, '/about')
    assert.equal(header.maxAge, 3600)
    assert.equal(header.sameSite, 'None')
    assert.equal(header.secure, true)
    assert.equal(header.httpOnly, true)
    assert.equal(header.partitioned, true)
  })

  it('overrides constructor properties in serialize()', async () => {
    let initialExpires = new Date('2030-01-01T00:00:00.000Z')
    let overrideExpires = new Date('2031-06-15T12:00:00.000Z')
    let cookie = createCookie('my-cookie', {
      domain: 'example.com',
      expires: initialExpires,
      path: '/initial',
      maxAge: 60,
      sameSite: 'Strict',
      secure: false,
      httpOnly: false,
    })

    let header = new SetCookie(
      await cookie.serialize('hello world', {
        domain: 'remix.run',
        expires: overrideExpires,
        path: '/about',
        maxAge: 3600,
        sameSite: 'None',
        secure: true,
        httpOnly: true,
      }),
    )

    assert.equal(header.domain, 'remix.run')
    assert.equal(header.expires?.toUTCString(), 'Sun, 15 Jun 2031 12:00:00 GMT')
    assert.equal(header.path, '/about')
    assert.equal(header.maxAge, 3600)
    assert.equal(header.sameSite, 'None')
    assert.equal(header.secure, true)
    assert.equal(header.httpOnly, true)

    // Constructor defaults on the instance remain unchanged
    assert.equal(cookie.domain, 'example.com')
    assert.equal(cookie.expires, initialExpires)
    assert.equal(cookie.path, '/initial')
    assert.equal(cookie.maxAge, 60)
    assert.equal(cookie.sameSite, 'Strict')
    assert.equal(cookie.secure, false)
    assert.equal(cookie.httpOnly, false)
  })

  it('parses and serializes empty string values for unsigned and signed cookies', async () => {
    let unsigned = createCookie('my-cookie')
    let unsignedSetCookie = await unsigned.serialize('')
    assert.equal(new SetCookie(unsignedSetCookie).value, '')
    assert.equal(await unsigned.parse(getCookieFromSetCookie(unsignedSetCookie)), '')

    let signed = createCookie('my-cookie', { secrets: ['secret1'] })
    let signedSetCookie = await signed.serialize('')
    assert.equal(new SetCookie(signedSetCookie).value, '')
    assert.equal(await signed.parse(getCookieFromSetCookie(signedSetCookie)), '')
  })

  it('parses and serializes unsigned string values', async () => {
    let cookie = createCookie('my-cookie')
    let setCookie = await cookie.serialize('hello world')
    let value = await cookie.parse(getCookieFromSetCookie(setCookie))
    assert.equal(value, 'hello world')
  })

  it('parses and serializes utf8, emoji, and special characters', async () => {
    let cookie = createCookie('my-cookie')

    let utf8SetCookie = await cookie.serialize('日本語 🍪 a=b; c%20d&e=f')
    let value = await cookie.parse(getCookieFromSetCookie(utf8SetCookie))

    assert.equal(value, '日本語 🍪 a=b; c%20d&e=f')
  })

  it('extracts the matching cookie from a header with multiple cookies', async () => {
    let cookie = createCookie('my-cookie')
    let pair = getCookieFromSetCookie(await cookie.serialize('hello world'))
    let value = await cookie.parse(`first=1; ${pair}; last=2`)

    assert.equal(value, 'hello world')
  })

  it('returns null for missing or empty Cookie headers', async () => {
    let cookie = createCookie('my-cookie')

    assert.equal(await cookie.parse(null), null)
    assert.equal(await cookie.parse(''), null)
    assert.equal(await cookie.parse('other-cookie=hello'), null)
  })

  it('returns null for malformed default-encoded values', async () => {
    let cookie = createCookie('my-cookie')

    // Invalid base64
    assert.equal(await cookie.parse('my-cookie=%%%'), null)
    // Valid base64 but invalid UTF-8 byte sequence for decodeURIComponent
    assert.equal(await cookie.parse(`my-cookie=${btoa('\xff')}`), null)
  })

  it('uses custom encode/decode functions as the unsigned cookie value codec', async () => {
    let cookie = createCookie('my-cookie', {
      encode(value) {
        return value.replaceAll(' ', '-')
      },
      decode(value) {
        return value.replaceAll('-', ' ')
      },
    })
    let setCookie = await cookie.serialize('hello michael')
    let value = await cookie.parse(getCookieFromSetCookie(setCookie))

    assert.equal(new SetCookie(setCookie).value, 'hello-michael')
    assert.equal(value, 'hello michael')
  })

  it('returns null when a custom decode function throws', async () => {
    let cookie = createCookie('my-cookie', {
      decode() {
        throw new Error('corrupt value')
      },
    })

    assert.equal(await cookie.parse('my-cookie=anything'), null)
  })

  it('signs custom encoded values without wrapping them in base64', async () => {
    let cookie = createCookie('my-cookie', {
      secrets: ['secret1'],
      encode(value) {
        return `debug.${value.replaceAll(' ', '-')}`
      },
      decode(value) {
        return value.replace(/^debug\./, '').replaceAll('-', ' ')
      },
    })
    let setCookie = await cookie.serialize('hello michael')
    let value = await cookie.parse(getCookieFromSetCookie(setCookie))

    assert.ok(new SetCookie(setCookie).value?.startsWith('debug.hello-michael.'))
    assert.equal(value, 'hello michael')
  })

  it('unsigns custom encoded values that contain periods', async () => {
    let encode = (value: string) => `debug.${value.replaceAll(' ', '.')}.v1`
    let decode = (value: string) =>
      value
        .replace(/^debug\./, '')
        .replace(/\.v1$/, '')
        .replaceAll('.', ' ')

    let cookie = createCookie('my-cookie', { secrets: ['secret1'], encode, decode })
    let cookie2 = createCookie('my-cookie', { secrets: ['secret2'], encode, decode })

    let setCookie = await cookie.serialize('hello michael')
    let pair = getCookieFromSetCookie(setCookie)

    assert.ok(new SetCookie(setCookie).value?.startsWith('debug.hello.michael.v1.'))
    assert.equal(await cookie.parse(pair), 'hello michael')
    assert.equal(await cookie2.parse(pair), null)
  })

  it('parses and serializes signed string values', async () => {
    let cookie = createCookie('my-cookie', { secrets: ['secret1'] })
    let setCookie = await cookie.serialize('hello michael')
    let rawValue = new SetCookie(setCookie).value!

    assert.ok(rawValue.includes('.'))
    assert.equal(await cookie.parse(getCookieFromSetCookie(setCookie)), 'hello michael')
  })

  it('returns null when parsing a signed cookie with the wrong secret', async () => {
    let cookie = createCookie('my-cookie', { secrets: ['secret1'] })
    let cookie2 = createCookie('my-cookie', { secrets: ['secret2'] })
    let setCookie = await cookie.serialize('hello michael')

    assert.equal(await cookie2.parse(getCookieFromSetCookie(setCookie)), null)
  })

  it('returns null when a signed cookie payload or signature is tampered with', async () => {
    let cookie = createCookie('my-cookie', { secrets: ['secret1'] })
    let rawValue = new SetCookie(await cookie.serialize('hello michael')).value!
    let dotIndex = rawValue.lastIndexOf('.')
    let payload = rawValue.slice(0, dotIndex)
    let signature = rawValue.slice(dotIndex + 1)

    // Tamper with payload while keeping original signature
    let tamperedPayload = btoa('hello intruder') + '.' + signature
    assert.equal(await cookie.parse(`my-cookie=${tamperedPayload}`), null)

    // Tamper with signature while keeping original payload
    let flippedChar = signature[0] === 'A' ? 'B' : 'A'
    let tamperedSignature = payload + '.' + flippedChar + signature.slice(1)
    assert.equal(await cookie.parse(`my-cookie=${tamperedSignature}`), null)
  })

  it('returns null when a signed cookie has invalid base64 in its signature', async () => {
    let cookie = createCookie('my-cookie', { secrets: ['secret1'] })
    let setCookie = await cookie.serialize('hello michael')

    // Append characters that are invalid for base64 decoding
    assert.equal(await cookie.parse(getCookieFromSetCookie(setCookie) + '%^&'), null)
  })

  it('returns null when a signed cookie receives an unsigned value without a separator', async () => {
    let unsigned = createCookie('my-cookie')
    let signed = createCookie('my-cookie', { secrets: ['secret1'] })
    let unsignedPair = getCookieFromSetCookie(await unsigned.serialize('hello michael'))

    assert.equal(await signed.parse(unsignedPair), null)
    assert.equal(await signed.parse('my-cookie=plainvalue'), null)
  })

  it('supports secret rotation', async () => {
    let oldCookie = createCookie('my-cookie', { secrets: ['secret1'] })
    let setCookie1 = await oldCookie.serialize('mjackson')
    let pair1 = getCookieFromSetCookie(setCookie1)
    assert.equal(await oldCookie.parse(pair1), 'mjackson')

    // A new secret enters the rotation at the front of the array
    let rotatedCookie = createCookie('my-cookie', { secrets: ['secret2', 'secret1'] })

    // Still parses cookies signed with the older secret
    assert.equal(await rotatedCookie.parse(pair1), 'mjackson')

    // Serializes using the new primary secret (secrets[0])
    let setCookie2 = await rotatedCookie.serialize('mjackson')
    let pair2 = getCookieFromSetCookie(setCookie2)
    assert.notEqual(setCookie1, setCookie2)
    assert.equal(await rotatedCookie.parse(pair2), 'mjackson')
    assert.equal(await oldCookie.parse(pair2), null)

    // Once the old secret is retired, only cookies signed with the new secret parse
    let newCookie = createCookie('my-cookie', { secrets: ['secret2'] })
    assert.equal(await newCookie.parse(pair2), 'mjackson')
    assert.equal(await newCookie.parse(pair1), null)
  })
})
