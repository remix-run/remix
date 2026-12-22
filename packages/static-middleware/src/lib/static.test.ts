import * as assert from '@remix-run/assert'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it, beforeEach, afterEach } from '@remix-run/test'

import { createRouter } from '@remix-run/fetch-router'
import { formData } from '@remix-run/form-data-middleware'
import { methodOverride } from '@remix-run/method-override-middleware'

import { staticFiles, type StaticFilesOptions } from './static.ts'

describe('staticFiles middleware', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'static-files-test-'))
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  function createTestFile(filename: string, content: string, date?: Date) {
    let filePath = path.join(tmpDir, filename)
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, content)

    if (date) {
      fs.utimesSync(filePath, date, date)
    }

    return filePath
  }

  function createStaticRouter(root = tmpDir, options?: StaticFilesOptions) {
    let router = createRouter()
    let fallback = () => new Response('Fallback Handler', { status: 404 })
    let middleware = [staticFiles(root, options)]

    router.get('/*', { middleware, handler: fallback })
    router.head('/*', { middleware, handler: fallback })

    return router
  }

  describe('basic functionality', () => {
    it('serves files with GET and HEAD including nested directories and relative roots', async () => {
      createTestFile('test.txt', 'Hello, World!')
      createTestFile('dir/subdir/file.txt', 'Nested file')

      let relativeRoot = path.relative(process.cwd(), tmpDir)
      let router = createStaticRouter(relativeRoot)

      let getResponse = await router.fetch('https://remix.run/test.txt')
      assert.equal(getResponse.status, 200)
      assert.equal(await getResponse.text(), 'Hello, World!')
      assert.equal(getResponse.headers.get('Content-Type'), 'text/plain; charset=utf-8')

      let headResponse = await router.fetch('https://remix.run/test.txt', { method: 'HEAD' })
      assert.equal(headResponse.status, 200)
      assert.equal(await headResponse.text(), '')
      assert.equal(headResponse.headers.get('Content-Type'), 'text/plain; charset=utf-8')

      let nestedResponse = await router.fetch('https://remix.run/dir/subdir/file.txt')
      assert.equal(nestedResponse.status, 200)
      assert.equal(await nestedResponse.text(), 'Nested file')
    })

    it('falls through for missing files, directories without index, and non-existent roots', async () => {
      fs.mkdirSync(path.join(tmpDir, 'subdir'))
      createTestFile('subdir/other.txt', 'Not an index file')

      let router = createStaticRouter()

      let missingResponse = await router.fetch('https://remix.run/nonexistent.txt')
      assert.equal(missingResponse.status, 404)
      assert.equal(await missingResponse.text(), 'Fallback Handler')

      let dirResponse = await router.fetch('https://remix.run/subdir')
      assert.equal(dirResponse.status, 404)
      assert.equal(await dirResponse.text(), 'Fallback Handler')

      let missingRootRouter = createStaticRouter(path.join(tmpDir, 'does-not-exist'))
      let missingRootResponse = await missingRootRouter.fetch('https://remix.run/test.txt')
      assert.equal(missingRootResponse.status, 404)
      assert.equal(await missingRootResponse.text(), 'Fallback Handler')
    })

    it('passes a request that is not for a file on after one filesystem call', async (t) => {
      createTestFile('test.txt', 'Hello, World!')
      let realpath = t.mock.method(fs.promises, 'realpath')
      let stat = t.mock.method(fs.promises, 'stat')

      let router = createRouter({ middleware: [staticFiles(tmpDir)] })
      router.get('/posts/:slug', () => new Response('Post'))

      let response = await router.fetch('https://remix.run/posts/hello')

      assert.equal(await response.text(), 'Post')
      assert.deepEqual(
        realpath.mock.calls.map((call) => call.arguments[0]),
        [path.join(tmpDir, 'posts/hello')],
      )
      assert.equal(stat.mock.calls.length, 0)
    })

    it('passes directory paths on without filesystem calls when it has no index or listing', async (t) => {
      createTestFile('docs/index.html', '<h1>Docs</h1>')
      let realpath = t.mock.method(fs.promises, 'realpath')
      let stat = t.mock.method(fs.promises, 'stat')

      let router = createRouter({ middleware: [staticFiles(tmpDir, { index: false })] })
      router.get('/', () => new Response('Home'))
      router.get('/docs/', () => new Response('Docs route'))

      assert.equal(await (await router.fetch('https://remix.run/')).text(), 'Home')
      assert.equal(await (await router.fetch('https://remix.run/docs/')).text(), 'Docs route')
      assert.equal(realpath.mock.calls.length, 0)
      assert.equal(stat.mock.calls.length, 0)
    })

    it('serves files and directories starting with .. inside the root while blocking escapes', async () => {
      let publicDir = path.join(tmpDir, 'public')
      createTestFile('secret.txt', 'Secret content')
      createTestFile('public-secret/secret.txt', 'Sibling secret')
      createTestFile('public/..foo.txt', 'Dotdot file')
      createTestFile('public/..dir/file.txt', 'Dotdot dir file')
      fs.symlinkSync(
        path.join(tmpDir, 'public-secret', 'secret.txt'),
        path.join(publicDir, 'sibling-leak.txt'),
      )

      let router = createStaticRouter(publicDir)

      let dotdotFileResponse = await router.fetch('https://remix.run/..foo.txt')
      assert.equal(dotdotFileResponse.status, 200)
      assert.equal(await dotdotFileResponse.text(), 'Dotdot file')

      let dotdotDirResponse = await router.fetch('https://remix.run/..dir/file.txt')
      assert.equal(dotdotDirResponse.status, 200)
      assert.equal(await dotdotDirResponse.text(), 'Dotdot dir file')

      let traversalResponse = await router.fetch('https://remix.run/../secret.txt')
      assert.equal(traversalResponse.status, 404)

      let siblingPrefixResponse = await router.fetch('https://remix.run/sibling-leak.txt')
      assert.equal(siblingPrefixResponse.status, 404)
    })

    it('ignores non-GET and non-HEAD requests', async () => {
      createTestFile('test.txt', 'Hello, World!')

      let router = createRouter()
      let middleware = [staticFiles(tmpDir)]
      let methods = ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'] as const

      for (let method of methods) {
        router.route(method, '/*path', {
          middleware,
          handler: () => new Response(`${method} fallback`, { status: 404 }),
        })
      }

      for (let method of methods) {
        let response = await router.fetch('https://remix.run/test.txt', { method })
        assert.equal(response.status, 404)
        assert.equal(await response.text(), `${method} fallback`)
      }
    })

    it('supports multiple static middleware instances in priority order', async () => {
      createTestFile('primary/shared.txt', 'from primary')
      createTestFile('primary/only-primary.txt', 'primary only')
      createTestFile('secondary/shared.txt', 'from secondary')
      createTestFile('secondary/only-secondary.txt', 'secondary only')

      let router = createRouter()
      router.get('/*', {
        middleware: [
          staticFiles(path.join(tmpDir, 'primary')),
          staticFiles(path.join(tmpDir, 'secondary')),
        ],
        handler: () => new Response('Fallback Handler', { status: 404 }),
      })

      let shared = await router.fetch('https://remix.run/shared.txt')
      assert.equal(shared.status, 200)
      assert.equal(await shared.text(), 'from primary')

      let secondary = await router.fetch('https://remix.run/only-secondary.txt')
      assert.equal(secondary.status, 200)
      assert.equal(await secondary.text(), 'secondary only')

      let missing = await router.fetch('https://remix.run/missing.txt')
      assert.equal(missing.status, 404)
      assert.equal(await missing.text(), 'Fallback Handler')
    })
  })

  describe('headers and range requests', () => {
    it('supports ETag conditional requests and Last-Modified by default', async () => {
      let lastModified = new Date('2025-01-01T00:00:00.000Z')
      createTestFile('test.txt', 'Hello, World!', lastModified)
      let router = createStaticRouter()

      let response = await router.fetch('https://remix.run/test.txt')
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'Hello, World!')
      assert.equal(response.headers.get('ETag'), 'W/"13-1735689600000"')
      assert.equal(response.headers.get('Last-Modified'), lastModified.toUTCString())

      let notModified = await router.fetch('https://remix.run/test.txt', {
        headers: { 'If-None-Match': 'W/"13-1735689600000"' },
      })
      assert.equal(notModified.status, 304)
      assert.equal(await notModified.text(), '')
    })

    it('forwards file response options to disable validators and set Cache-Control', async () => {
      createTestFile('test.txt', 'Hello, World!', new Date('2025-01-01T00:00:00.000Z'))
      let router = createStaticRouter(tmpDir, {
        etag: false,
        lastModified: false,
        cacheControl: 'public, max-age=3600',
      })

      let response = await router.fetch('https://remix.run/test.txt')
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'Hello, World!')
      assert.equal(response.headers.get('ETag'), null)
      assert.equal(response.headers.get('Last-Modified'), null)
      assert.equal(response.headers.get('Cache-Control'), 'public, max-age=3600')
    })

    it('defaults acceptRanges by MIME compressibility and supports boolean and function overrides', async () => {
      createTestFile('test.txt', 'Hello, World!')
      createTestFile('clip.mp4', '0123456789abcdef')

      let defaultRouter = createStaticRouter()
      let defaultText = await defaultRouter.fetch('https://remix.run/test.txt', {
        headers: { Range: 'bytes=0-4' },
      })
      assert.equal(defaultText.status, 200)
      assert.equal(defaultText.headers.get('Accept-Ranges'), null)
      assert.equal(await defaultText.text(), 'Hello, World!')

      let defaultVideo = await defaultRouter.fetch('https://remix.run/clip.mp4', {
        headers: { Range: 'bytes=0-3' },
      })
      assert.equal(defaultVideo.status, 206)
      assert.equal(defaultVideo.headers.get('Accept-Ranges'), 'bytes')
      assert.equal(defaultVideo.headers.get('Content-Range'), 'bytes 0-3/16')
      assert.equal(defaultVideo.headers.get('Content-Length'), '4')
      assert.equal(await defaultVideo.text(), '0123')

      let enabledRouter = createStaticRouter(tmpDir, { acceptRanges: true })
      let enabledText = await enabledRouter.fetch('https://remix.run/test.txt', {
        headers: { Range: 'bytes=0-4' },
      })
      assert.equal(enabledText.status, 206)
      assert.equal(enabledText.headers.get('Accept-Ranges'), 'bytes')
      assert.equal(enabledText.headers.get('Content-Range'), 'bytes 0-4/13')
      assert.equal(enabledText.headers.get('Content-Length'), '5')
      assert.equal(await enabledText.text(), 'Hello')

      let disabledRouter = createStaticRouter(tmpDir, { acceptRanges: false })
      let disabledVideo = await disabledRouter.fetch('https://remix.run/clip.mp4', {
        headers: { Range: 'bytes=0-3' },
      })
      assert.equal(disabledVideo.status, 200)
      assert.equal(disabledVideo.headers.get('Accept-Ranges'), null)
      assert.equal(await disabledVideo.text(), '0123456789abcdef')

      let seenFiles: Array<{ name: string; type: string }> = []
      let fnRouter = createStaticRouter(tmpDir, {
        acceptRanges(file) {
          seenFiles.push({ name: file.name, type: file.type })
          return file.type.startsWith('video/')
        },
      })
      let fnText = await fnRouter.fetch('https://remix.run/test.txt', {
        headers: { Range: 'bytes=0-4' },
      })
      assert.equal(fnText.status, 200)
      assert.equal(fnText.headers.get('Accept-Ranges'), null)
      assert.equal(await fnText.text(), 'Hello, World!')

      let fnVideo = await fnRouter.fetch('https://remix.run/clip.mp4', {
        headers: { Range: 'bytes=4-7' },
      })
      assert.equal(fnVideo.status, 206)
      assert.equal(fnVideo.headers.get('Accept-Ranges'), 'bytes')
      assert.equal(fnVideo.headers.get('Content-Range'), 'bytes 4-7/16')
      assert.equal(await fnVideo.text(), '4567')
      assert.deepEqual(seenFiles, [
        { name: 'test.txt', type: 'text/plain' },
        { name: 'clip.mp4', type: 'video/mp4' },
      ])
    })
  })

  describe('path containment and symlinks', () => {
    it('blocks path traversal, percent-encoded traversal, and absolute paths', async () => {
      createTestFile('secret.txt', 'Secret content')
      createTestFile('public/allowed.txt', 'Allowed content')

      let publicDir = path.join(tmpDir, 'public')
      let router = createStaticRouter(publicDir)

      let allowed = await router.fetch('https://remix.run/allowed.txt')
      assert.equal(allowed.status, 200)
      assert.equal(await allowed.text(), 'Allowed content')

      let dotDot = await router.fetch('https://remix.run/../secret.txt')
      assert.equal(dotDot.status, 404)
      assert.equal(await dotDot.text(), 'Fallback Handler')

      let encodedDotDot = await router.fetch('https://remix.run/%2e%2e/secret.txt')
      assert.equal(encodedDotDot.status, 404)
      assert.equal(await encodedDotDot.text(), 'Fallback Handler')

      let absolute = await router.fetch(`https://remix.run/${path.join(tmpDir, 'secret.txt')}`)
      assert.equal(absolute.status, 404)
      assert.equal(await absolute.text(), 'Fallback Handler')
    })

    it('serves symlinked files inside the root using the requested path metadata', async () => {
      let publicDir = path.join(tmpDir, 'public')
      fs.mkdirSync(publicDir)
      fs.writeFileSync(path.join(publicDir, 'asset.txt'), 'console.log("safe")')
      fs.symlinkSync(path.join(publicDir, 'asset.txt'), path.join(publicDir, 'asset.js'))
      let files: Array<{ name: string; type: string }> = []

      let router = createStaticRouter(publicDir, {
        acceptRanges(file) {
          files.push({ name: file.name, type: file.type })
          return false
        },
      })

      let response = await router.fetch('https://remix.run/asset.js')
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'console.log("safe")')
      assert.equal(response.headers.get('Content-Type'), 'text/javascript; charset=utf-8')
      assert.deepEqual(files, [{ name: 'asset.js', type: 'text/javascript' }])
    })

    it('blocks symlinks escaping the root, including prefix-collision siblings and directory or index symlinks', async () => {
      let publicDir = path.join(tmpDir, 'public')
      fs.mkdirSync(path.join(publicDir, 'sub'), { recursive: true })
      createTestFile('secret.txt', 'Secret content')
      createTestFile('public-secret/sibling.txt', 'Sibling secret')
      createTestFile('private/secret.txt', 'Private file')
      createTestFile('private/index.html', 'Private index')
      createTestFile('public/sub/index.htm', 'Safe fallback index')

      fs.symlinkSync(path.join(tmpDir, 'secret.txt'), path.join(publicDir, 'leak.txt'))
      fs.symlinkSync(
        path.join(tmpDir, 'public-secret/sibling.txt'),
        path.join(publicDir, 'sibling.txt'),
      )
      fs.symlinkSync(path.join(tmpDir, 'private'), path.join(publicDir, 'private'), 'dir')
      fs.symlinkSync(path.join(tmpDir, 'secret.txt'), path.join(publicDir, 'sub/index.html'))

      let router = createStaticRouter(publicDir)

      for (let pathname of ['/leak.txt', '/sibling.txt', '/private/secret.txt', '/private']) {
        let response = await router.fetch(`https://remix.run${pathname}`)
        assert.equal(response.status, 404)
        assert.equal(await response.text(), 'Fallback Handler')
      }

      // Symlinked index.html outside root is skipped in favor of contained index.htm
      let subResponse = await router.fetch('https://remix.run/sub/')
      assert.equal(subResponse.status, 200)
      assert.equal(await subResponse.text(), 'Safe fallback index')
    })
  })

  describe('filter option', () => {
    it('passes the leading-slash-stripped relative path to filter and skips rejected requests', async () => {
      createTestFile('index.html', '<h1>Home</h1>')
      createTestFile('secret.txt', 'Secret')
      createTestFile('public.txt', 'Public')

      let seenPaths: string[] = []
      let router = createStaticRouter(tmpDir, {
        filter(relativePath) {
          seenPaths.push(relativePath)
          return !relativePath.includes('secret')
        },
      })

      let rootResponse = await router.fetch('https://remix.run/')
      assert.equal(rootResponse.status, 200)
      assert.equal(await rootResponse.text(), '<h1>Home</h1>')

      let secretResponse = await router.fetch('https://remix.run/secret.txt')
      assert.equal(secretResponse.status, 404)
      assert.equal(await secretResponse.text(), 'Fallback Handler')

      let publicResponse = await router.fetch('https://remix.run///public.txt')
      assert.equal(publicResponse.status, 200)
      assert.equal(await publicResponse.text(), 'Public')

      assert.deepEqual(seenPaths, ['', 'secret.txt', 'public.txt'])
    })
  })

  describe('index option', () => {
    it('serves default index files for root and subdirectories with or without trailing slash', async () => {
      createTestFile('index.html', '<h1>Root Index</h1>')
      createTestFile('both/index.html', '<h1>HTML Index</h1>')
      createTestFile('both/index.htm', '<h1>HTM Index</h1>')
      createTestFile('htm-only/index.htm', '<h1>HTM Only</h1>')

      let router = createStaticRouter(tmpDir, { index: true })

      let root = await router.fetch('https://remix.run/')
      assert.equal(root.status, 200)
      assert.equal(await root.text(), '<h1>Root Index</h1>')
      assert.equal(root.headers.get('Content-Type'), 'text/html; charset=utf-8')

      let withSlash = await router.fetch('https://remix.run/both/')
      assert.equal(withSlash.status, 200)
      assert.equal(await withSlash.text(), '<h1>HTML Index</h1>')

      let withoutSlash = await router.fetch('https://remix.run/both')
      assert.equal(withoutSlash.status, 200)
      assert.equal(await withoutSlash.text(), '<h1>HTML Index</h1>')

      let htmFallback = await router.fetch('https://remix.run/htm-only/')
      assert.equal(htmFallback.status, 200)
      assert.equal(await htmFallback.text(), '<h1>HTM Only</h1>')
      assert.equal(htmFallback.headers.get('Content-Type'), 'text/html; charset=utf-8')
    })

    it('tries custom index files in order and skips entries escaping the root', async () => {
      createTestFile('secret.txt', 'Secret')
      createTestFile('public/home.html', '<h1>Home Page</h1>')
      createTestFile('public/default.html', '<h1>Default Page</h1>')

      let router = createStaticRouter(path.join(tmpDir, 'public'), {
        index: ['../secret.txt', 'missing.html', 'home.html', 'default.html'],
      })

      let response = await router.fetch('https://remix.run/')
      assert.equal(response.status, 200)
      assert.equal(await response.text(), '<h1>Home Page</h1>')
    })

    it('disables index serving with index: false or an empty array', async () => {
      createTestFile('subdir/index.html', '<h1>Index Page</h1>')

      let falseRouter = createStaticRouter(tmpDir, { index: false })
      let falseResponse = await falseRouter.fetch('https://remix.run/subdir/')
      assert.equal(falseResponse.status, 404)
      assert.equal(await falseResponse.text(), 'Fallback Handler')

      let emptyRouter = createStaticRouter(tmpDir, { index: [] })
      let emptyResponse = await emptyRouter.fetch('https://remix.run/subdir/')
      assert.equal(emptyResponse.status, 404)
      assert.equal(await emptyResponse.text(), 'Fallback Handler')
    })
  })

  describe('listFiles option', () => {
    it('lists folders without sizes, formats metadata, escapes HTML, and handles root vs nested parent links', async () => {
      createTestFile('downloads/folder10/nested/file.txt', 'Nested file')
      fs.mkdirSync(path.join(tmpDir, 'downloads/folder2'))
      createTestFile("downloads/a&'b'.bin", 'x'.repeat(1536))
      createTestFile('downloads/empty.txt', '')
      createTestFile('downloads/index.html', '<h1>Index</h1>')

      let router = createRouter({
        middleware: [staticFiles(tmpDir, { listFiles: true, index: false })],
      })

      let response = await router.fetch('https://remix.run/downloads')
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('Content-Type'), 'text/html; charset=UTF-8')

      let body = await response.text()
      let rows = [...body.matchAll(/<tr class="file-row">([\s\S]*?)<\/tr>/g)].map(
        (match) => match[1],
      )
      assert.equal(rows.length, 6)
      assert.match(rows[0], /href="\/"[\s\S]*?\.\./)
      assert.match(rows[1], /href="\/downloads\/folder2"/)
      assert.match(rows[1], /<td class="size-cell"><\/td>/)
      assert.match(rows[1], /<td class="type-cell">Folder<\/td>/)
      assert.match(rows[2], /href="\/downloads\/folder10"/)
      assert.match(rows[2], /<td class="size-cell"><\/td>/)
      assert.match(rows[2], /<td class="type-cell">Folder<\/td>/)
      assert.match(rows[3], /href="\/downloads\/a&amp;&#39;b&#39;\.bin"/)
      assert.match(rows[3], /a&amp;&#39;b&#39;\.bin<\/a>/)
      assert.match(rows[3], /<td class="size-cell">1\.5 kB<\/td>/)
      assert.match(rows[3], /<td class="type-cell">application\/octet-stream<\/td>/)
      assert.match(rows[4], /href="\/downloads\/empty\.txt"/)
      assert.match(rows[4], /<td class="size-cell">0 B<\/td>/)
      assert.match(rows[4], /<td class="type-cell">text\/plain<\/td>/)
      assert.match(rows[5], /href="\/downloads\/index\.html"/)
      assert.match(rows[5], /<td class="size-cell">14 B<\/td>/)
      assert.match(rows[5], /<td class="type-cell">text\/html<\/td>/)

      // Root listing omits the parent ".." row
      let rootResponse = await router.fetch('https://remix.run/')
      assert.equal(rootResponse.status, 200)
      let rootBody = await rootResponse.text()
      let rootRows = [...rootBody.matchAll(/<tr class="file-row">([\s\S]*?)<\/tr>/g)].map(
        (match) => match[1],
      )
      assert.equal(rootRows.length, 1)
      assert.match(rootRows[0], /href="\/downloads"/)
    })

    it('only reads immediate entries on repeated GET and HEAD listings', async (t) => {
      createTestFile('folder/nested/file.txt', 'Nested file')
      createTestFile('other/file.txt', 'Other file')
      createTestFile('readme.txt', 'Read me')

      let rootPath = await fs.promises.realpath(tmpDir)
      let readdir = t.mock.method(fs.promises, 'readdir')
      let stat = t.mock.method(fs.promises, 'stat')

      let router = createRouter({
        middleware: [staticFiles(tmpDir, { listFiles: true })],
      })

      for (let method of ['GET', 'GET', 'HEAD']) {
        readdir.mock.calls.length = 0
        stat.mock.calls.length = 0

        let response = await router.fetch('https://remix.run/', { method })
        assert.equal(response.status, 200)
        await response.text()

        assert.deepEqual(
          readdir.mock.calls.map((call) => call.arguments[0]),
          [rootPath],
        )
        assert.deepEqual(
          stat.mock.calls.map((call) => call.arguments[0]),
          [rootPath, path.join(rootPath, 'readme.txt')],
        )
      }
    })

    it('serves index files before generating a listing', async () => {
      createTestFile('index.html', '<h1>Index</h1>')
      createTestFile('folder/nested/file.txt', 'Nested file')

      let router = createRouter({
        middleware: [staticFiles(tmpDir, { listFiles: true })],
      })

      let response = await router.fetch('https://remix.run/')
      assert.equal(response.status, 200)
      assert.equal(await response.text(), '<h1>Index</h1>')
    })
  })

  describe('method-override integration', () => {
    it('uses the overridden context.method rather than the raw request method', async () => {
      createTestFile('test.txt', 'Hello, World!')

      let router = createRouter({
        middleware: [formData(), methodOverride()],
      })
      router.delete('/*path', {
        middleware: [staticFiles(tmpDir)],
        handler: () => new Response('DELETE handler called', { status: 200 }),
      })
      router.get('/*path', {
        middleware: [staticFiles(tmpDir)],
        handler: () => new Response('GET handler fallback', { status: 404 }),
      })

      let deletePayload = new FormData()
      deletePayload.append('_method', 'DELETE')
      let deleteResponse = await router.fetch('https://remix.run/test.txt', {
        method: 'POST',
        body: deletePayload,
      })
      assert.equal(deleteResponse.status, 200)
      assert.equal(await deleteResponse.text(), 'DELETE handler called')

      let getPayload = new FormData()
      getPayload.append('_method', 'GET')
      let getResponse = await router.fetch('https://remix.run/test.txt', {
        method: 'POST',
        body: getPayload,
      })
      assert.equal(getResponse.status, 200)
      assert.equal(await getResponse.text(), 'Hello, World!')
      assert.equal(getResponse.headers.get('Content-Type'), 'text/plain; charset=utf-8')
    })
  })
})
