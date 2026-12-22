import * as assert from 'remix/assert'
import { createRouter } from 'remix/router'
import type { RequestContext, Router } from 'remix/router'
import { describe, it } from 'remix/test'

import { crawl } from './crawl.ts'
import type { CrawlOptions } from './crawl.ts'

function html(content: string): Response {
  return new Response(content, { headers: { 'Content-Type': 'text/html' } })
}

function css(content = ''): Response {
  return new Response(content, { headers: { 'Content-Type': 'text/css' } })
}

function js(content = ''): Response {
  return new Response(content, { headers: { 'Content-Type': 'application/javascript' } })
}

async function collectPaths<context extends RequestContext<any, any>>(
  router: Router<context>,
  options?: CrawlOptions,
): Promise<string[]> {
  let visited: string[] = []
  for await (let { pathname } of crawl(router, options)) {
    visited.push(pathname)
  }
  return visited
}

describe('crawl(router)', () => {
  it('visits the root path by default', async () => {
    let router = createRouter()
    router.get('/', () => html('hello'))

    let visited: [string, string, string][] = []
    for await (let { pathname, filepath, response } of crawl(router)) {
      visited.push([pathname, filepath, await response.text()])
    }
    assert.deepEqual(visited, [['/', '/index.html', 'hello']])
  })

  it('visits custom initial paths', async () => {
    let router = createRouter()
    router.get('/a', () => html('A'))
    router.get('/b', () => html('B'))

    let visited: [string, string, string][] = []
    for await (let { pathname, filepath, response } of crawl(router, {
      paths: ['/a', '/b'],
    })) {
      visited.push([pathname, filepath, await response.text()])
    }
    assert.deepEqual(visited, [
      ['/a', '/a/index.html', 'A'],
      ['/b', '/b/index.html', 'B'],
    ])
  })

  it('uses correct file paths based on content type', async () => {
    let router = createRouter()
    router.get('/', () => html('<html></html>'))
    router.get('/about', () => html('<html></html>'))
    router.get('/about/', () => html('<html></html>'))
    router.get('/style.css', () => css('body {}'))
    router.get('/app.js', () => js('console.log()'))

    let filePaths: string[] = []
    for await (let { filepath } of crawl(router, {
      paths: ['/', '/about', '/about/', '/style.css', '/app.js'],
    })) {
      filePaths.push(filepath)
    }
    assert.deepEqual(filePaths, [
      '/index.html',
      '/about/index.html',
      '/about/index.html',
      '/style.css',
      '/app.js',
    ])
  })

  it('follows links by default and skips them when spider is false', async () => {
    let router = createRouter()
    router.get('/', () => html('<a href="/about">About</a>'))
    router.get('/about', () => html('<html></html>'))

    assert.deepEqual(await collectPaths(router), ['/', '/about'])
    assert.deepEqual(await collectPaths(router, { spider: false }), ['/'])
  })

  it('always queues CSS, JS, image, and preload assets even when spider is false', async () => {
    let router = createRouter()
    router.get('/', () =>
      html(`
        <link rel="stylesheet" href="/style.css">
        <link rel="preload" href="/preload.css" as="style">
        <link rel="prefetch" href="/prefetch.js">
        <link rel="modulepreload" href="/module.js">
        <script src="/app.js"></script>
        <img src="/logo.png">
        <a href="/ignored">Ignored</a>
      `),
    )
    router.get('/style.css', () => css('body {}'))
    router.get('/preload.css', () => css())
    router.get('/prefetch.js', () => js())
    router.get('/module.js', () => js())
    router.get('/app.js', () => js())
    router.get('/logo.png', () => new Response('', { headers: { 'Content-Type': 'image/png' } }))
    router.get('/ignored', () => html('<html></html>'))

    assert.deepEqual(await collectPaths(router, { spider: false }), [
      '/',
      '/style.css',
      '/preload.css',
      '/prefetch.js',
      '/module.js',
      '/app.js',
      '/logo.png',
    ])
  })

  it('skips external, protocol-relative, and non-navigable hrefs', async () => {
    let router = createRouter()
    router.get('/', () =>
      html(`
        <a href="http://example.com/page">HTTP</a>
        <a href="https://example.com/page">HTTPS</a>
        <a href="//example.com/page">Protocol-relative</a>
        <a href="#section">Anchor</a>
        <a href="mailto:a@b.com">Email</a>
        <a href="tel:123">Phone</a>
        <a href="javascript:void(0)">JS</a>
        <a href="data:text/plain,hello">Data</a>
        <a href="/real">Real</a>
      `),
    )
    router.get('/real', () => html('<html></html>'))

    assert.deepEqual(await collectPaths(router), ['/', '/real'])
  })

  it('does not follow links with rel="nofollow"', async () => {
    let router = createRouter()
    router.get('/', () =>
      html('<a href="/nofollow" rel="nofollow">Skip</a><a href="/follow">Follow</a>'),
    )
    router.get('/follow', () => html('<html></html>'))

    assert.deepEqual(await collectPaths(router), ['/', '/follow'])
  })

  it('resolves relative hrefs and strips query strings and fragments', async () => {
    let router = createRouter()
    router.get('/blog/', () => html('<a href="post-1?tab=api#details">Post 1</a>'))
    router.get('/blog/post-1', () => html('<html></html>'))

    assert.deepEqual(await collectPaths(router, { paths: ['/blog/'] }), ['/blog/', '/blog/post-1'])
  })

  it('throws on non-2xx responses and redirects without Location', async () => {
    let notFoundRouter = createRouter()
    notFoundRouter.get(
      '/',
      () => new Response('Not Found', { status: 404, statusText: 'Not Found' }),
    )

    await assert.rejects(() => collectPaths(notFoundRouter), {
      message: 'Crawl failed: 404 Not Found (/)',
    })

    let brokenRedirectRouter = createRouter()
    brokenRedirectRouter.get('/broken', () => new Response(null, { status: 302 }))

    await assert.rejects(() => collectPaths(brokenRedirectRouter, { paths: ['/broken'] }), {
      message: 'Crawl failed: redirect has no Location header (/broken)',
    })
  })

  it('writes static redirect pages and visits only same-site destinations', async () => {
    let router = createRouter()
    router.get(
      '/old',
      () =>
        new Response(null, {
          status: 308,
          headers: { Location: '/new?from=old&mode=fast' },
        }),
    )
    router.get(
      '/external',
      () =>
        new Response(null, {
          status: 301,
          headers: { Location: 'https://example.com/moved' },
        }),
    )
    router.get('/new', () => html('<html><body>New</body></html>'))

    let results: { pathname: string; filepath: string; body: string }[] = []
    for await (let { pathname, filepath, response } of crawl(router, {
      paths: ['/old', '/external'],
    })) {
      results.push({ pathname, filepath, body: await response.text() })
    }

    assert.deepEqual(
      results.map((result) => [result.pathname, result.filepath]),
      [
        ['/old', '/old/index.html'],
        ['/external', '/external/index.html'],
        ['/new', '/new/index.html'],
      ],
    )
    assert.match(
      results[0].body,
      /http-equiv="refresh" content="0; url=\/new\?from=old&amp;mode=fast"/,
    )
    assert.match(
      results[1].body,
      /http-equiv="refresh" content="0; url=https:\/\/example\.com\/moved"/,
    )
  })

  it('fetches pages concurrently when concurrency > 1', async () => {
    let router = createRouter()
    let held: (() => void)[] = []

    // Hold each child page until all three are in flight at once. A crawler that fetched them one
    // at a time would never release the first one.
    function heldHtml(content: string): Promise<Response> {
      let response = new Promise<Response>((resolve) => held.push(() => resolve(html(content))))
      if (held.length === 3) held.splice(0).forEach((release) => release())
      return response
    }

    router.get('/', () => html('<a href="/a">A</a><a href="/b">B</a><a href="/c">C</a>'))
    router.get('/a', () => heldHtml('<html></html>'))
    router.get('/b', () => heldHtml('<html></html>'))
    router.get('/c', () => heldHtml('<html></html>'))

    let visited = await collectPaths(router, { concurrency: 3 })
    assert.deepEqual(visited.toSorted(), ['/', '/a', '/b', '/c'])
  })

  it('does not visit the same path twice', async () => {
    let router = createRouter()
    router.get('/', () => html('<a href="/shared">Shared</a>'))
    router.get('/about', () => html('<a href="/shared">Shared</a>'))
    router.get('/shared', () => html('<html></html>'))

    assert.deepEqual(await collectPaths(router, { paths: ['/', '/about'] }), [
      '/',
      '/about',
      '/shared',
    ])
  })

  it('follows same-site link[rel="alternate"] unless cross-origin or nofollow', async () => {
    let router = createRouter()
    router.get('/', () =>
      html(`
        <link rel="alternate" type="text/markdown" href="/follow.md">
        <link rel="alternate nofollow" type="text/markdown" href="/skip.md">
        <link rel="alternate" type="application/rss+xml" href="https://example.com/feed.xml">
        <link rel="alternate" type="application/rss+xml" href="//example.com/feed.xml">
      `),
    )
    router.get(
      '/follow.md',
      () => new Response('follow', { headers: { 'Content-Type': 'text/markdown' } }),
    )
    router.get(
      '/skip.md',
      () => new Response('skip', { headers: { 'Content-Type': 'text/markdown' } }),
    )

    assert.deepEqual((await collectPaths(router)).toSorted(), ['/', '/follow.md'])
  })

  it('respects meta robots and googlebot nofollow directives while still queuing assets', async () => {
    let router = createRouter()
    router.get('/robots', () =>
      html(`
        <meta name="robots" content="nofollow">
        <link rel="stylesheet" href="/style.css">
        <a href="/about">About</a>
      `),
    )
    router.get('/combined', () =>
      html(`
        <meta name="robots" content="noindex, nofollow">
        <a href="/about">About</a>
      `),
    )
    router.get('/googlebot', () =>
      html(`
        <meta name="googlebot" content="nofollow">
        <a href="/about">About</a>
      `),
    )
    router.get('/style.css', () => css())
    router.get('/about', () => html('<html></html>'))

    assert.deepEqual(
      (await collectPaths(router, { paths: ['/robots', '/combined', '/googlebot'] })).toSorted(),
      ['/combined', '/googlebot', '/robots', '/style.css'],
    )
  })

  it('follows links when meta robots does not include nofollow', async () => {
    let router = createRouter()
    router.get('/', () =>
      html(`
        <meta name="robots" content="noindex">
        <a href="/about">About</a>
      `),
    )
    router.get('/about', () => html('<html></html>'))

    assert.deepEqual(await collectPaths(router), ['/', '/about'])
  })
})
