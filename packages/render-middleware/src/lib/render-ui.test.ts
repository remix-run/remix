import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createRouter, type Middleware, type MiddlewareContext } from '@remix-run/fetch-router'
import { createCookie } from '@remix-run/cookie'
import { csp, getCspNonce } from '@remix-run/csp-middleware'
import { SetCookie } from '@remix-run/headers/set-cookie'
import { createMemorySessionStorage } from '@remix-run/session/memory-storage'
import { session } from '@remix-run/session-middleware'
import { jsx } from '@remix-run/component/jsx-runtime'
import {
  clientEntry,
  createElement,
  css,
  Frame,
  type Handle,
  type RemixNode,
} from '@remix-run/component'

import { render } from '../index.ts'

type IsEqual<left, right> =
  (<type>() => type extends left ? 1 : 2) extends <type>() => type extends right ? 1 : 2
    ? true
    : false

function expectTypeEquality<_check extends true>() {}

describe('render', () => {
  it('adds a typed Remix component renderer to request context and preserves custom response init', async () => {
    let middleware = render()
    type AppContext = MiddlewareContext<[typeof middleware]>
    let router = createRouter<AppContext>({ middleware: [middleware] })

    router.get('/', (context) => {
      expectTypeEquality<
        IsEqual<typeof context.render, (node: RemixNode, init?: ResponseInit) => Response>
      >()

      return context.render(createElement('h1', {}, 'Hello'), {
        status: 201,
        headers: { 'X-Test': 'render' },
      })
    })
    router.get('/status-only', (context) =>
      context.render(createElement('p', {}, 'Missing'), { status: 404 }),
    )
    router.get('/custom-type', (context) =>
      context.render(createElement('p', {}, 'XHTML'), {
        headers: { 'Content-Type': 'application/xhtml+xml; charset=utf-8' },
      }),
    )
    router.get(
      '/plain',
      () => new Response('plain text', { status: 202, headers: { 'Content-Type': 'text/plain' } }),
    )

    let response = await router.fetch('https://remix.run/')
    assert.equal(response.status, 201)
    assert.equal(response.headers.get('Content-Type'), 'text/html; charset=UTF-8')
    assert.equal(response.headers.get('X-Test'), 'render')
    assert.match(await response.text(), /^<!DOCTYPE html><h1>Hello<\/h1>/)

    let statusOnly = await router.fetch('https://remix.run/status-only')
    assert.equal(statusOnly.status, 404)
    assert.equal(statusOnly.headers.get('Content-Type'), 'text/html; charset=UTF-8')

    let customType = await router.fetch('https://remix.run/custom-type')
    assert.equal(customType.status, 200)
    assert.equal(customType.headers.get('Content-Type'), 'application/xhtml+xml; charset=utf-8')

    let plain = await router.fetch('https://remix.run/plain')
    assert.equal(plain.status, 202)
    assert.equal(plain.headers.get('Content-Type'), 'text/plain')
    assert.equal(await plain.text(), 'plain text')
  })

  it('makes the inherited nonce available to children outside the CSP middleware scope', async () => {
    let childNonce: string | undefined
    let router = createRouter({ middleware: [render()] as const })
    router.get('/', {
      middleware: [
        csp({
          policy({ nonce }) {
            return { scriptSrc: [`'nonce-${nonce}'`] }
          },
        }),
      ],
      handler: (context) => context.render(createElement(Frame, { src: '/redirect' })),
    })
    router.get('/redirect', () => Response.redirect('https://remix.run/child'))
    router.get('/child', (context) => {
      childNonce = getCspNonce(context)
      return context.render(
        jsx('script', { nonce: childNonce, children: 'globalThis.child = true' }),
      )
    })

    let response = await router.fetch('https://remix.run/')
    let html = await response.text()
    assert.ok(childNonce)
    assert.equal(
      response.headers.get('Content-Security-Policy'),
      `script-src 'nonce-${childNonce}'`,
    )
    assert.ok(html.includes(`<script nonce="${childNonce}">`))

    let independent = await router.fetch('https://remix.run/child')
    let independentHtml = await independent.text()
    assert.equal(childNonce, undefined)
    assert.equal(independent.headers.get('Content-Security-Policy'), null)
    assert.doesNotMatch(independentHtml, /nonce=/)
  })

  it('shares the document nonce with frame resources and isolates independent frame requests', async () => {
    let router = createRouter({
      middleware: [
        csp({
          policy({ nonce }) {
            return { scriptSrc: [`'nonce-${nonce}'`], styleSrc: [`'nonce-${nonce}'`] }
          },
        }),
        render({
          assets: {
            async getScriptEntry() {
              return {
                href: '/assets/island.js',
                importMap: { imports: { island: '/assets/island.js' } },
                preloads: ['/assets/island.js'],
              }
            },
          },
        }),
      ] as const,
    })
    let Island = clientEntry('file:///app/island.ts#Island', function Island() {
      return () => createElement('p', { mix: css({ color: 'red' }) }, 'Island')
    })
    router.get('/', (context) =>
      context.render(
        createElement(
          'html',
          {},
          createElement('head'),
          createElement('body', {}, createElement(Frame, { src: '/child' })),
        ),
      ),
    )
    router.get('/child', (context) => context.render(createElement(Island)))

    let response = await router.fetch('https://remix.run/')
    let html = await response.text()
    let nonce = response.headers.get('Content-Security-Policy')?.match(/'nonce-([^']+)'/)?.[1]
    assert.ok(nonce)

    assert.equal(
      response.headers.get('Content-Security-Policy'),
      `script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'`,
    )
    let styles = html.match(/<style\b[^>]*>/g) ?? []
    assert.equal(styles.length, 1)
    assert.ok(styles.every((tag) => tag.includes(`nonce="${nonce}"`)))
    assert.ok(html.includes(`<script data-rmx-import-map type="importmap" nonce="${nonce}">`))
    assert.ok(
      html.includes(
        `<link data-rmx-module-preload rel="modulepreload" href="/assets/island.js" nonce="${nonce}" />`,
      ),
    )
    let frameResponse = await router.fetch('https://remix.run/child', {
      headers: { 'X-Remix-Frame': 'true' },
    })
    let frameHtml = await frameResponse.text()
    let frameStyles = frameHtml.match(/<style\b[^>]*>/g) ?? []
    let frameNonce = frameResponse.headers
      .get('Content-Security-Policy')
      ?.match(/'nonce-([^']+)'/)?.[1]
    assert.ok(frameNonce)
    assert.notEqual(frameNonce, nonce)

    assert.equal(frameStyles.length, 1)
    assert.ok(frameStyles.every((style) => style.includes(`nonce="${frameNonce}"`)))
    assert.ok(!frameHtml.includes(`nonce="${nonce}"`))
  })

  it('propagates the document nonce through redirects to non-blocking frames', async () => {
    let router = createRouter({
      middleware: [
        csp({
          policy({ nonce }) {
            return { styleSrc: [`'nonce-${nonce}'`] }
          },
        }),
        render(),
      ] as const,
    })
    router.get('/', (context) =>
      context.render(
        createElement(Frame, { src: '/redirect', fallback: createElement('p', {}, 'Loading') }),
      ),
    )
    router.get('/redirect', () => Response.redirect('https://remix.run/child'))
    router.get('/child', (context) =>
      context.render(
        createElement(
          'section',
          {},
          createElement('p', { mix: css({ color: 'red' }) }, 'Child'),
          jsx('script', { nonce: getCspNonce(context), children: 'globalThis.child = true' }),
        ),
      ),
    )

    let response = await router.fetch('https://remix.run/')
    let html = await response.text()
    let nonce = response.headers.get('Content-Security-Policy')?.match(/'nonce-([^']+)'/)?.[1]
    assert.ok(nonce)

    assert.match(html, /<p>Loading<\/p>/)
    assert.match(html, /<template\b[^>]*>[\s\S]*?<style data-rmx-style=/)
    let styles = html.match(/<style\b[^>]*>/g) ?? []
    assert.equal(styles.length, 1)
    assert.ok(styles.every((tag) => tag.includes(`nonce="${nonce}"`)))
    assert.ok(html.includes(`<script nonce="${nonce}">globalThis.child = true</script>`))
  })

  it('keeps flash messages available to every frame in the document', async () => {
    let router = createRouter({
      middleware: [
        session(createCookie('session', { secrets: ['secret'] }), createMemorySessionStorage()),
        render(),
      ] as const,
    })
    router.post('/save', (context) => {
      context.session.flash('message', 'Saved!')
      return new Response(null, { status: 303, headers: { Location: '/' } })
    })
    router.get('/', (context) =>
      context.render(
        createElement(
          'main',
          {},
          createElement(Frame, { src: '/redirect' }),
          createElement(Frame, { src: '/message' }),
          createElement(Frame, { src: '/message', fallback: createElement('p', {}, 'Loading') }),
          createElement(Frame, { src: 'https://cdn.remix.run/message' }),
        ),
      ),
    )
    router.get(
      '/redirect',
      () => new Response(null, { status: 302, headers: { Location: '/message' } }),
    )
    router.get('/message', (context) =>
      context.render(
        createElement('p', {}, `Message: ${context.session.get('message') ?? 'none'}`),
      ),
    )

    let saveResponse = await router.fetch('https://remix.run/save', { method: 'POST' })
    let cookie = new SetCookie(saveResponse.headers.getSetCookie()[0])
    let headers = { Cookie: `${cookie.name}=${cookie.value}` }

    let html = await (await router.fetch('https://remix.run/', { headers })).text()
    assert.equal(html.match(/Message: Saved!/g)?.length, 3)
    // Cross-origin frames do not receive credentials, so they do not share the session either.
    assert.equal(html.match(/Message: none/g)?.length, 1)

    let nextHtml = await (await router.fetch('https://remix.run/', { headers })).text()
    assert.equal(nextHtml.match(/Message: none/g)?.length, 4)
  })

  it('resolves nested and targeted frames through the current router', async () => {
    let middleware = render()
    let router = createRouter({ middleware: [middleware] as const })
    let frameRequestHeaders: Headers[] = []

    function FrameLocation(handle: Handle) {
      return () => createElement('p', {}, `${handle.frame.src} (top: ${handle.frames.top.src})`)
    }

    router.post('/start', (context) =>
      context.render(createElement(Frame, { name: 'outer', src: '/frames/first' })),
    )
    router.get('/frames/first', (context) => {
      frameRequestHeaders.push(context.request.headers)
      return context.render(
        createElement(
          'section',
          {},
          createElement(FrameLocation),
          createElement(Frame, { name: 'inner', src: './second' }),
          createElement(Frame, { src: './unnamed' }),
        ),
      )
    })
    router.get('/frames/second', (context) => {
      frameRequestHeaders.push(context.request.headers)
      return context.render(createElement(FrameLocation))
    })
    router.get('/frames/unnamed', (context) => {
      frameRequestHeaders.push(context.request.headers)
      return context.render(createElement(FrameLocation))
    })

    let response = await router.fetch(
      new Request('https://remix.run/start', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Accept-Encoding': 'gzip',
          Authorization: 'Bearer secret',
          'Content-Length': '2',
          'Content-Type': 'application/json',
          Cookie: 'session=abc',
          'If-None-Match': '"v1"',
          Range: 'bytes=0-10',
          'Sec-Fetch-Dest': 'document',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'same-origin',
          'Sec-Fetch-User': '?1',
          'X-Remix-Top-Frame-Src': 'https://evil.example/spoofed',
          'X-Session-Token': 'token',
        },
        body: '{}',
      }),
    )
    let html = await response.text()

    // Non-frame requests ignore a spoofed X-Remix-Top-Frame-Src header
    assert.match(html, /https:\/\/remix\.run\/frames\/first \(top: https:\/\/remix\.run\/start\)/)
    assert.match(html, /https:\/\/remix\.run\/frames\/second \(top: https:\/\/remix\.run\/start\)/)
    assert.equal(frameRequestHeaders.length, 3)
    assert.equal(frameRequestHeaders[0]?.get('Accept'), 'text/html')
    assert.equal(frameRequestHeaders[0]?.get('Accept-Encoding'), 'identity')
    assert.equal(frameRequestHeaders[0]?.get('Authorization'), 'Bearer secret')
    assert.equal(frameRequestHeaders[0]?.get('Cookie'), 'session=abc')
    assert.equal(frameRequestHeaders[0]?.get('X-Session-Token'), 'token')
    assert.equal(frameRequestHeaders[0]?.get('X-Remix-Frame'), 'true')
    assert.equal(frameRequestHeaders[0]?.get('X-Remix-Target'), 'outer')
    assert.equal(frameRequestHeaders[0]?.get('X-Remix-Top-Frame-Src'), 'https://remix.run/start')
    assert.equal(frameRequestHeaders[0]?.get('Content-Length'), null)
    assert.equal(frameRequestHeaders[0]?.get('Content-Type'), null)
    assert.equal(frameRequestHeaders[0]?.get('If-None-Match'), null)
    assert.equal(frameRequestHeaders[0]?.get('Range'), null)
    assert.equal(frameRequestHeaders[0]?.get('Sec-Fetch-Dest'), null)
    assert.equal(frameRequestHeaders[0]?.get('Sec-Fetch-Mode'), null)
    assert.equal(frameRequestHeaders[0]?.get('Sec-Fetch-Site'), null)
    assert.equal(frameRequestHeaders[0]?.get('Sec-Fetch-User'), null)
    assert.equal(frameRequestHeaders[1]?.get('X-Remix-Target'), 'inner')
    // Unnamed child inside a targeted frame does not inherit X-Remix-Target
    assert.equal(frameRequestHeaders[2]?.get('X-Remix-Target'), null)

    // Browser-initiated frame requests preserve X-Remix-Top-Frame-Src
    let browserFrameResponse = await router.fetch('https://remix.run/frames/unnamed', {
      headers: {
        'X-Remix-Frame': 'true',
        'X-Remix-Top-Frame-Src': 'https://remix.run/dashboard',
      },
    })
    assert.match(
      await browserFrameResponse.text(),
      /https:\/\/remix\.run\/frames\/unnamed \(top: https:\/\/remix\.run\/dashboard\)/,
    )
  })

  it('follows frame redirects, strips headers on cross-origin hops, and preserves non-2xx HTML', async () => {
    let middleware = render()
    let router = createRouter({ middleware: [middleware] as const })
    let directCrossOriginHeaders: Headers | undefined
    let redirectedCrossOriginHeaders: Headers | undefined

    router.get('/redirect-frame', (context) =>
      context.render(
        createElement(
          'main',
          {},
          createElement(Frame, { src: '/redirect' }),
          createElement(Frame, { src: '/invalid' }),
          createElement(Frame, { src: '/not-a-redirect' }),
          createElement(Frame, { src: '/empty-ok' }),
          createElement(Frame, { src: 'https://other.example/cross-origin' }),
          createElement(Frame, { name: 'ext', src: '/redirect-to-cross-origin' }),
        ),
      ),
    )
    router.get('/redirect', () => new Response(null, { status: 302, headers: { Location: '/ok' } }))
    router.get(
      '/ok',
      () =>
        new Response('<strong>Redirected</strong>', { headers: { 'Content-Type': 'text/html' } }),
    )
    router.get(
      '/invalid',
      () =>
        new Response('<p>Validation failed</p>', {
          status: 422,
          headers: { 'Content-Type': 'text/html' },
        }),
    )
    router.get(
      '/not-a-redirect',
      () =>
        new Response('<p>Multiple choices</p>', {
          status: 300,
          headers: { 'Content-Type': 'text/html', Location: '/ok' },
        }),
    )
    router.get(
      '/empty-ok',
      () => new Response(null, { status: 200, headers: { 'Content-Type': 'text/html' } }),
    )
    router.get('/cross-origin', (context) => {
      directCrossOriginHeaders = context.request.headers
      return new Response('<span>Cross origin</span>', {
        headers: { 'Content-Type': 'text/html' },
      })
    })
    router.get(
      '/redirect-to-cross-origin',
      () =>
        new Response(null, {
          status: 302,
          headers: { Location: 'https://other.example/redirected-cross-origin' },
        }),
    )
    router.get('/redirected-cross-origin', (context) => {
      redirectedCrossOriginHeaders = context.request.headers
      return new Response('<span>Redirected cross origin</span>', {
        headers: { 'Content-Type': 'text/html' },
      })
    })

    let response = await router.fetch(
      new Request('https://remix.run/redirect-frame', {
        headers: {
          Authorization: 'Bearer secret',
          Cookie: 'session=abc',
          'X-Api-Key': 'api-secret',
          'X-Session-Token': 'session-secret',
        },
      }),
    )
    let html = await response.text()

    assert.match(html, /<strong>Redirected<\/strong>/)
    assert.match(html, /<p>Validation failed<\/p>/)
    assert.match(html, /<p>Multiple choices<\/p>/)
    assert.match(html, /<span>Cross origin<\/span>/)
    assert.match(html, /<span>Redirected cross origin<\/span>/)
    for (let headers of [directCrossOriginHeaders, redirectedCrossOriginHeaders]) {
      assert.equal(headers?.get('Authorization'), null)
      assert.equal(headers?.get('Cookie'), null)
      assert.equal(headers?.get('X-Api-Key'), null)
      assert.equal(headers?.get('X-Session-Token'), null)
      assert.equal(headers?.get('X-Remix-Top-Frame-Src'), null)
      assert.equal(headers?.get('X-Remix-Frame'), 'true')
    }
    assert.equal(redirectedCrossOriginHeaders?.get('X-Remix-Target'), 'ext')
  })

  it('rejects when frame redirects exceed the maximum limit', async () => {
    let errors: unknown[] = []
    let router = createRouter({
      middleware: [render({ onError: (error) => errors.push(error) })] as const,
    })

    router.get('/', (context) => context.render(createElement(Frame, { src: '/loop' })))
    router.get('/loop', () => new Response(null, { status: 302, headers: { Location: '/loop' } }))

    await assert.rejects(
      router.fetch('https://remix.run/'),
      /Too many frame redirects while resolving https:\/\/remix\.run\/loop/,
    )
    assert.equal(errors.length, 1)
    assert.match(String(errors[0]), /Too many frame redirects/)
  })

  it('rejects non-HTML frame responses', async () => {
    let errors: unknown[] = []
    let middleware = render({ onError: (error) => errors.push(error) })
    let router = createRouter({ middleware: [middleware] as const })

    router.get('/', (context) => context.render(createElement(Frame, { src: '/text' })))
    router.get('/text', () => new Response('Not UI'))

    await assert.rejects(router.fetch('https://remix.run/'), /Frame response must be HTML/)
    assert.equal(errors.length, 1)
    assert.match(String(errors[0]), /Frame response must be HTML/)
  })

  it('rejects failed frame responses without UI', async () => {
    let errors: unknown[] = []
    let middleware = render({ onError: (error) => errors.push(error) })
    let router = createRouter({ middleware: [middleware] as const })

    router.get('/', (context) => context.render(createElement(Frame, { src: '/missing' })))
    router.get(
      '/missing',
      () =>
        new Response(null, {
          status: 404,
          statusText: 'Not Found',
          headers: { 'Content-Type': 'text/html' },
        }),
    )

    await assert.rejects(
      router.fetch('https://remix.run/'),
      /Failed to resolve frame: 404 Not Found/,
    )
    assert.equal(errors.length, 1)
    assert.match(String(errors[0]), /Failed to resolve frame: 404 Not Found/)
  })

  it('renders frame bodies from context.render() in place without a leaked doctype', async () => {
    let middleware = render()
    let router = createRouter({ middleware: [middleware] as const })

    router.get('/', (context) =>
      context.render(
        createElement(
          'main',
          {},
          createElement(Frame, { src: '/blocking' }),
          createElement('p', {}, 'after'),
          createElement(Frame, { src: '/async', fallback: createElement('p', {}, 'loading') }),
        ),
      ),
    )
    router.get('/blocking', (context) =>
      context.render(createElement('h2', {}, 'Blocking content')),
    )
    router.get('/async', (context) => context.render(createElement('h2', {}, 'Async content')))

    let response = await router.fetch('https://remix.run/')
    let html = await response.text()

    // The blocking frame body renders at its slot, ahead of subsequent markup
    let slot = html.match(/<!-- rmx:f:[^ ]+ -->([\s\S]*?)<!-- \/rmx:f -->/)
    assert.match(slot?.[1] ?? '', /<h2>Blocking content<\/h2>/)
    assert.ok(html.indexOf('Blocking content') < html.indexOf('<p>after</p>'))
    // The non-blocking frame body streams as a template chunk
    assert.match(
      html,
      /<template id="f[^"]+">[\s\S]*?Async content[\s\S]*?<!--rmx:template-end--><\/template>/,
    )
    // The frame responses' own doctypes are stripped from the outer document
    assert.doesNotMatch(html.slice('<!DOCTYPE html>'.length), /<!DOCTYPE html>/i)
  })

  it('resolves source client entries through the asset server', async () => {
    let errors: unknown[] = []
    let resolvedEntries: string[] = []
    let assets = {
      async getScriptEntry(source: string) {
        resolvedEntries.push(source)
        return {
          href: '/assets/counter-123.js',
          importMap: { imports: { package: '/assets/package-789.js' } },
          preloads: ['/assets/shared-456.js'],
        }
      },
    }
    let middleware = render({ assets, onError: (error) => errors.push(error) })
    let router = createRouter({ middleware: [middleware] as const })
    let Counter = clientEntry('file:///app/counter.ts#Counter', function () {
      return () => createElement('button', {}, 'Count')
    })
    let NamedEntry = clientEntry('file:///app/named-entry.ts', function NamedEntry() {
      return () => createElement('p', {}, 'Named')
    })
    let PublicEntry = clientEntry('/public/widget.js#PublicEntry', function () {
      return () => createElement('p', {}, 'Public')
    })
    let CdnEntry = clientEntry('https://cdn.example/widget.js#CdnEntry', function () {
      return () => createElement('p', {}, 'CDN')
    })
    let MissingExportEntry = clientEntry('file:///app/missing-export.ts', function () {
      return () => createElement('p', {}, 'Missing export')
    })

    router.get('/', (context) =>
      context.render(
        createElement(
          'main',
          {},
          createElement(Counter),
          createElement(NamedEntry),
          createElement(PublicEntry),
          createElement(CdnEntry),
        ),
      ),
    )
    router.get('/missing-export', (context) => context.render(createElement(MissingExportEntry)))

    let response = await router.fetch('https://remix.run/')
    let html = await response.text()

    assert.deepEqual(resolvedEntries, ['file:///app/counter.ts', 'file:///app/named-entry.ts'])
    assert.match(html, /\/assets\/counter-123\.js/)
    assert.match(
      html,
      /<script data-rmx-import-map type="importmap">\{"imports":\{"package":"\/assets\/package-789\.js"\}\}<\/script>/,
    )
    assert.match(
      html,
      /<link data-rmx-module-preload rel="modulepreload" href="\/assets\/shared-456\.js" \/>/,
    )
    assert.match(html, /"exportName":"Counter"/)
    assert.match(html, /"exportName":"NamedEntry"/)
    assert.match(html, /\/public\/widget\.js/)
    assert.match(html, /https:\/\/cdn\.example\/widget\.js/)

    await assert.rejects(
      router.fetch('https://remix.run/missing-export'),
      /entry ID \(e\.g\., import\.meta\.url \+ "#ExportName"\)/,
    )
    assert.equal(errors.length, 1)
    assert.match(String(errors[0]), /import\.meta\.url \+ "#ExportName"/)
  })

  it('uses the UI renderer client entry rules when no asset server is configured', async () => {
    let errors: unknown[] = []
    let middleware = render({ onError: (error) => errors.push(error) })
    let router = createRouter({ middleware: [middleware] as const })
    let PublicEntry = clientEntry('/assets/public.js#PublicEntry', function () {
      return () => createElement('p', {}, 'Public')
    })
    let MissingPublicExportEntry = clientEntry('/assets/missing-export.js', function () {
      return () => createElement('p', {}, 'Missing public export')
    })
    let SourceEntry = clientEntry('file:///Users/alice/private/source.ts', function () {
      return () => createElement('p', {}, 'Source')
    })

    router.get('/', (context) => context.render(createElement(PublicEntry)))
    router.get('/missing-public-export', (context) =>
      context.render(createElement(MissingPublicExportEntry)),
    )
    router.get('/source', (context) => context.render(createElement(SourceEntry)))

    let response = await router.fetch('https://remix.run/')
    let html = await response.text()

    assert.match(html, /\/assets\/public\.js/)
    assert.match(html, /"exportName":"PublicEntry"/)

    await assert.rejects(
      router.fetch('https://remix.run/missing-public-export'),
      /entry ID \(e\.g\., "\/js\/module\.js#ExportName"\)/,
    )
    assert.doesNotMatch(String(errors[0]), /import\.meta\.url/)

    await assert.rejects(
      router.fetch('https://remix.run/source'),
      /file: source entry ID without an asset server.*render\(\{ assets \}\)/,
    )
    assert.doesNotMatch(String(errors[1]), /Users\/alice/)
  })

  it('renders error pages from the router error handler', async () => {
    let handledErrors: unknown[] = []
    let actionError = new Error('Action failed')
    let router = createRouter({
      middleware: [render()],
      errorHandler(error, context) {
        handledErrors.push(error)
        return context.render(createElement('h1', {}, 'Something went wrong'), { status: 500 })
      },
    })

    router.get('/', () => {
      throw actionError
    })

    let response = await router.fetch('https://remix.run/')

    assert.equal(response.status, 500)
    assert.equal(response.headers.get('Content-Type'), 'text/html; charset=UTF-8')
    assert.match(await response.text(), /<h1>Something went wrong<\/h1>/)
    assert.deepEqual(handledErrors, [actionError])
  })

  it('renders the router error handler response inside a frame whose action throws', async () => {
    let router = createRouter({
      middleware: [render()],
      errorHandler(_, context) {
        return context.render(createElement('p', {}, 'Frame failed'), { status: 500 })
      },
    })

    router.get('/', (context) =>
      context.render(
        createElement(
          'main',
          {},
          createElement('h1', {}, 'Page'),
          createElement(Frame, { src: '/broken' }),
        ),
      ),
    )
    router.get('/broken', () => {
      throw new Error('Frame action failed')
    })

    let response = await router.fetch('https://remix.run/')
    let html = await response.text()

    assert.equal(response.status, 200)
    assert.match(html, /<h1>Page<\/h1>/)
    assert.match(html, /<p>Frame failed<\/p>/)
  })

  it('does not send shell render errors to the router error handler', async () => {
    let errorHandlerCalls = 0
    let router = createRouter({
      middleware: [render({ onError() {} })],
      errorHandler(_, context) {
        errorHandlerCalls++
        return context.render(createElement('h1', {}, 'Something went wrong'), { status: 500 })
      },
    })
    let renderError = new Error('Broken component')

    function Broken() {
      return () => {
        throw renderError
      }
    }

    router.get('/', (context) => context.render(createElement(Broken)))

    await assert.rejects(router.fetch('https://remix.run/'), renderError)
    assert.equal(errorHandlerCalls, 0)
  })

  it('rejects GET, HEAD, and rebuilt responses when shell rendering fails', async () => {
    let errors: unknown[] = []
    let middleware = render({ onError: (error) => errors.push(error) })
    let router = createRouter({ middleware: [middleware] as const })
    let renderError = new Error('Broken component')

    function Broken() {
      return () => {
        throw renderError
      }
    }

    let rebuildResponse: Middleware = async (_context, next) => {
      let response = await next()
      return new Response(response.body, response)
    }

    router.get('/', (context) => context.render(createElement('main', {}, createElement(Broken))))
    router.get('/rebuilt', {
      middleware: [rebuildResponse],
      handler: (context) => context.render(createElement('main', {}, createElement(Broken))),
    })

    await assert.rejects(router.fetch('https://remix.run/'), renderError)
    await assert.rejects(router.fetch('https://remix.run/', { method: 'HEAD' }), renderError)
    await assert.rejects(router.fetch('https://remix.run/rebuilt'), renderError)
    assert.deepEqual(errors, [renderError, renderError, renderError])
  })

  it('reports shell errors without rejecting when inner middleware replaces the body', async () => {
    let errors: unknown[] = []
    let reported = Promise.withResolvers<void>()
    let middleware = render({
      onError(error) {
        errors.push(error)
        reported.resolve()
      },
    })
    let router = createRouter({ middleware: [middleware] as const })
    let renderError = new Error('Broken component')

    function Broken() {
      return () => {
        throw renderError
      }
    }

    let replaceBody: Middleware = async (_context, next) => {
      let response = await next()
      await response.body?.cancel()
      return new Response('Replaced', response)
    }

    router.get('/', {
      middleware: [replaceBody],
      handler: (context) => context.render(createElement(Broken)),
    })

    let response = await router.fetch('https://remix.run/')
    await reported.promise

    assert.equal(await response.text(), 'Replaced')
    assert.deepEqual(errors, [renderError])
  })

  it('returns the shell before non-blocking frame content resolves', async () => {
    let router = createRouter({ middleware: [render()] as const })
    let releaseFrame: (() => void) | undefined
    let frameReleased = new Promise<void>((resolve) => {
      releaseFrame = resolve
    })

    router.get('/', (context) =>
      context.render(
        createElement(Frame, { src: '/pending', fallback: createElement('p', {}, 'Loading') }),
      ),
    )
    router.get('/pending', async (context) => {
      await frameReleased
      return context.render(createElement('p', {}, 'Loaded'))
    })

    let response = await router.fetch('https://remix.run/')
    assert.equal(response.status, 200)

    releaseFrame?.()
    let html = await response.text()
    assert.match(html, /<p>Loading<\/p>/)
    assert.match(html, /Loaded/)
  })

  it('keeps the shell response when streamed frame content throws', async () => {
    let errors: unknown[] = []
    let middleware = render({ onError: (error) => errors.push(error) })
    let router = createRouter({ middleware: [middleware] as const })
    let renderError = new Error('Broken frame component')

    function Broken() {
      return () => {
        throw renderError
      }
    }

    router.get('/', (context) =>
      context.render(
        createElement(Frame, { src: '/broken', fallback: createElement('p', {}, 'Loading') }),
      ),
    )
    router.get('/broken', (context) => context.render(createElement(Broken)))

    let response = await router.fetch('https://remix.run/')

    assert.equal(response.status, 200)
    assert.match(await response.text(), /<p>Loading<\/p>/)
    assert.deepEqual(errors, [renderError])
  })

  it('cancels internal frame requests with the original request', async () => {
    let middleware = render()
    let router = createRouter({ middleware: [middleware] as const })
    let frameStarted = Promise.withResolvers<void>()
    let frameAborted = Promise.withResolvers<unknown>()

    router.get('/', (context) => context.render(createElement(Frame, { src: '/slow' })))
    router.get('/slow', ({ request }) => {
      frameStarted.resolve()
      return new Promise<Response>((_resolve, reject) => {
        request.signal.addEventListener(
          'abort',
          () => {
            frameAborted.resolve(request.signal.reason)
            reject(request.signal.reason)
          },
          { once: true },
        )
      })
    })

    let controller = new AbortController()
    let reason = new Error('Request cancelled')
    let body = router
      .fetch(new Request('https://remix.run/', { signal: controller.signal }))
      .then((response) => response.text())
      .catch(() => '')

    await frameStarted.promise
    controller.abort(reason)
    assert.equal(await frameAborted.promise, reason)
    await body
  })

  it('cancels returned frame streams with the original request', async () => {
    let middleware = render()
    let router = createRouter({ middleware: [middleware] as const })
    let frameStreamStartedResolve: (() => void) | undefined
    let frameStreamStarted = new Promise<void>((resolve) => {
      frameStreamStartedResolve = resolve
    })
    let frameStreamCancelledResolve: ((reason: unknown) => void) | undefined
    let frameStreamCancelled = new Promise<unknown>((resolve) => {
      frameStreamCancelledResolve = resolve
    })

    router.get('/', (context) => context.render(createElement(Frame, { src: '/stream' })))
    router.get(
      '/stream',
      () =>
        new Response(
          new ReadableStream({
            pull() {
              frameStreamStartedResolve?.()
            },
            cancel(reason) {
              frameStreamCancelledResolve?.(reason)
            },
          }),
          { headers: { 'Content-Type': 'text/html' } },
        ),
    )

    let controller = new AbortController()
    let body = router
      .fetch(new Request('https://remix.run/', { signal: controller.signal }))
      .then((response) => response.text())
      .catch(() => '')
    let reason = new Error('Request cancelled')

    await frameStreamStarted
    controller.abort(reason)

    assert.equal(await frameStreamCancelled, reason)
    await body
  })

  it('reports rendering errors for browser-initiated frame requests via onError or console.error', async (t) => {
    let errors: unknown[] = []
    let reportError = t.mock.method(console, 'error', () => {})
    let renderError = new Error('Broken frame component')

    function Broken() {
      throw renderError
    }

    let customRouter = createRouter({
      middleware: [render({ onError: (error) => errors.push(error) })] as const,
    })
    customRouter.get('/frame', (context) => context.render(createElement(Broken)))

    await assert.rejects(
      customRouter.fetch('https://remix.run/frame', {
        headers: { 'X-Remix-Frame': 'true', 'X-Remix-Target': 'details' },
      }),
      renderError,
    )
    assert.deepEqual(errors, [renderError])

    let defaultRouter = createRouter({ middleware: [render()] as const })
    defaultRouter.get('/frame', (context) => context.render(createElement(Broken)))

    await assert.rejects(
      defaultRouter.fetch('https://remix.run/frame', { headers: { 'X-Remix-Frame': 'true' } }),
      renderError,
    )
    assert.equal(reportError.mock.calls.length, 1)
    assert.deepEqual(reportError.mock.calls[0].arguments, [renderError])
  })

  it('reports nested and redirected internal frame render errors once', async () => {
    let errors: unknown[] = []
    let childErrors: unknown[] = []
    let router = createRouter({
      middleware: [render({ onError: (error) => errors.push(error) })] as const,
    })
    let renderError = new Error('Broken child component')

    function Broken() {
      throw renderError
    }

    router.get('/direct', (context) => context.render(createElement(Frame, { src: '/child' })))
    router.get('/redirected', (context) =>
      context.render(createElement(Frame, { src: '/redirect' })),
    )
    router.get('/redirect', () => Response.redirect('https://remix.run/child'))
    router.get('/child', {
      middleware: [render({ onError: (error) => childErrors.push(error) })],
      handler: (context) => context.render(createElement(Broken)),
    })

    await assert.rejects(router.fetch('https://remix.run/direct'), renderError)
    assert.deepEqual(errors, [renderError])
    assert.deepEqual(childErrors, [])

    errors.length = 0
    await assert.rejects(
      router.fetch('https://remix.run/redirected', { headers: { 'X-Remix-Frame': 'true' } }),
      renderError,
    )
    assert.deepEqual(errors, [renderError])
    assert.deepEqual(childErrors, [])
  })

  it('prepends a single DOCTYPE for synchronous and streamed frame responses', async () => {
    let router = createRouter({ middleware: [render()] as const })

    router.get('/sync', (context) =>
      context.render(createElement('html', {}, createElement('body', {}, 'Sync'))),
    )
    router.get('/streamed', (context) =>
      context.render(
        createElement(
          'html',
          {},
          createElement(
            'body',
            {},
            createElement(Frame, { src: '/panel', fallback: createElement('p', {}, 'Loading') }),
          ),
        ),
      ),
    )
    router.get('/panel', (context) => context.render(createElement('p', {}, 'Loaded')))

    let syncHtml = await (await router.fetch('https://remix.run/sync')).text()
    assert.equal(
      syncHtml,
      '<!DOCTYPE html><html><body>Sync</body></html><!-- rmx:flush document -->',
    )

    let streamedHtml = await (await router.fetch('https://remix.run/streamed')).text()
    assert.equal(streamedHtml.startsWith('<!DOCTYPE html><html><body>'), true)
    assert.equal(streamedHtml.match(/<!doctype html>/gi)?.length, 1)
    assert.match(streamedHtml, /Loaded/)
  })
})
