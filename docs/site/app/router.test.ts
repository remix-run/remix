import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'

import * as assert from 'remix/assert'
import { afterAll, describe, it } from 'remix/test'

import { buildRegistry, getNavChain, type DocFile, type NavNode } from './data/registry.ts'
import { loadDocsNavigationItems } from './actions/guides/markdown-chapters.tsx'
import { createDocsRouter } from './router.ts'
import { getApiRouteHref, getDocsUrlPath } from './routes.ts'
import { createAssetServer } from './assets.ts'

const guides = await loadDocsNavigationItems()

describe('createDocsRouter()', () => {
  let assetServer = createAssetServer()
  let defaultRouter = createDocsRouter({
    assetServer,
    docsContext: {
      docFiles: [],
      docFilesLookup: new Map(),
      registry: buildRegistry([packageFile('remix/data-table')], guides),
    },
  })

  afterAll(() => assetServer.close())

  it('does not load generated docs output while creating the router', () => {
    let router = createDocsRouter({ assetServer })
    assert.equal(typeof router.fetch, 'function')
  })

  it('renders the home page with root asset URLs, persistent head order, and main navigation', async () => {
    let response = await defaultRouter.fetch(new Request('http://localhost/'))
    assert.equal(response.status, 200)
    let html = await response.text()

    // Root asset URLs
    assert.match(html, /src="\/_assets\/app\/actions\/public\/entry\.tsx"/)
    assert.match(html, /href="\/_assets\/app\/actions\/public\/entry\.tsx"/)
    assert.match(html, /href="\/_assets\/app\/actions\/public\/docs\.css"/)
    assert.match(html, /\/_assets\/docs-shared\/ui\/public\/docs-shell\.tsx/)
    assert.match(html, /\/_assets\/docs-shared\/ui\/public\/code-block-copy\.tsx/)

    // Persistent stylesheets stay ordered after variable head content
    let pagefindStylesIndex = html.indexOf(
      'data-rmx-key="docs-pagefind-stylesheet" href="/_assets/pagefind/pagefind-component-ui.css"',
    )
    let docsStylesIndex = html.indexOf(
      'data-rmx-key="docs-stylesheet" rel="stylesheet" href="/_assets/app/actions/public/docs.css"',
    )
    let importMapIndex = html.indexOf('type="importmap"')
    let entryPreloadIndex = html.indexOf(
      'rel="modulepreload" href="/_assets/app/actions/public/entry.tsx"',
    )
    let entryScriptIndex = html.indexOf(
      'data-rmx-key="docs-client-entry" type="module" src="/_assets/app/actions/public/entry.tsx"',
    )
    let pagefindScriptIndex = html.indexOf('data-rmx-key="docs-pagefind-client-entry"')

    assert.ok(pagefindStylesIndex >= 0)
    assert.ok(docsStylesIndex > pagefindStylesIndex)
    assert.ok(importMapIndex > docsStylesIndex)
    assert.ok(entryPreloadIndex > importMapIndex)
    assert.ok(entryScriptIndex > entryPreloadIndex)
    assert.ok(pagefindScriptIndex > entryScriptIndex)

    // Main navigation lists guides followed by a separate API Reference row
    let firstGuideIndex = html.indexOf('href="/start-here/"')
    let apiReferenceIndex = html.indexOf('>API Reference')
    assert.match(html, /<title[^>]*>Introduction \| Remix Docs<\/title>/)
    assert.match(html, /href="\/" aria-current="page"[^>]*>Introduction<\/a>/)
    assert.doesNotMatch(html, />Guides<\/h2>/)
    assert.doesNotMatch(html, />Packages<\/h2>/)
    assert.ok(firstGuideIndex >= 0)
    assert.ok(apiReferenceIndex > firstGuideIndex)
    assert.match(html, /href="\/api\/"[^>]*>API Reference/)
  })

  it('serves the API overview at /api/ with the API reference menu open', async () => {
    let response = await defaultRouter.fetch(new Request('http://localhost/api/'))
    assert.equal(response.status, 200)
    let html = await response.text()

    assert.match(html, /<title[^>]*>API Reference \| Remix Docs<\/title>/)
    assert.match(html, /data-pagefind-filter="section:API Reference"/)
    assert.match(html, /href="\/api\/" aria-current="page"[^>]*>API Reference<\/a>/)
    assert.match(html, /data-api-nav-back[^>]*>.*Docs<\/a>/s)
    assert.match(html, />Packages<\/h2>/)
    assert.match(html, /href="\/api\/data-table\/"[^>]*api-nav-node/)
    assert.match(html, /<h2 id="installation">/)
  })

  it('serves guides at the root and package pages under /api/', async () => {
    let chapter = await defaultRouter.fetch(new Request('http://localhost/start-here/'))
    assert.equal(chapter.status, 200)
    assert.match(await chapter.text(), /<title[^>]*>Getting Started/)

    let markdown = await defaultRouter.fetch(new Request('http://localhost/start-here.md'))
    assert.equal(markdown.status, 200)
    assert.equal(markdown.headers.get('Content-Type'), 'text/markdown; charset=utf-8')

    let reference = await defaultRouter.fetch(new Request('http://localhost/api/data-table/'))
    assert.equal(reference.status, 200)
    let referenceHtml = await reference.text()
    assert.match(referenceHtml, /API reference for remix\/data-table/)
    assert.match(referenceHtml, /data-pagefind-filter="kind:Package Overview"/)

    let rootPackage = await defaultRouter.fetch(new Request('http://localhost/data-table/'))
    assert.equal(rootPackage.status, 404)

    let missingGuide = await defaultRouter.fetch(new Request('http://localhost/nope.md'))
    assert.equal(missingGuide.status, 404)

    let missingApi = await defaultRouter.fetch(new Request('http://localhost/api/missing/'))
    assert.equal(missingApi.status, 404)
    assert.match(await missingApi.text(), /Could not find a document at:/)
  })

  it('serves the home page and API overview as markdown', async () => {
    let home = await defaultRouter.fetch(new Request('http://localhost/index.md'))
    assert.equal(home.status, 200)
    assert.equal(home.headers.get('Content-Type'), 'text/markdown; charset=utf-8')
    let homeMarkdown = await home.text()
    assert.match(homeMarkdown, /^# Introduction\n/)
    assert.match(homeMarkdown, /```sh\r?\nnpx remix new my-app\r?\n/)
    assert.doesNotMatch(homeMarkdown, /::frame/)

    let api = await defaultRouter.fetch(new Request('http://localhost/api.md'))
    assert.equal(api.status, 200)
    assert.equal(api.headers.get('Content-Type'), 'text/markdown; charset=utf-8')
    let apiMarkdown = await api.text()
    assert.match(apiMarkdown, /^# API Reference\n/)
    assert.match(apiMarkdown, /\r?\n## Installation\r?\n/)

    let homeHtml = await (await defaultRouter.fetch(new Request('http://localhost/'))).text()
    assert.match(homeHtml, /rel="alternate" type="text\/markdown" href="\/index\.md"/)
    let apiHtml = await (await defaultRouter.fetch(new Request('http://localhost/api/'))).text()
    assert.match(apiHtml, /rel="alternate" type="text\/markdown" href="\/api\.md"/)
  })

  it('keeps guides in the root panel on direct API reference requests', async () => {
    let response = await defaultRouter.fetch(new Request('http://localhost/api/data-table/'))
    assert.equal(response.status, 200)
    let html = await response.text()
    let rootPanel = /<div data-api-nav-panel="before"[^>]*>(.*?)<\/div>/s.exec(html)?.[1] ?? ''

    assert.match(html, /data-api-nav-back[^>]*>.*API Reference<\/a>/s)
    assert.match(html, /href="\/api\/data-table\/" aria-current="page"[^>]*>data-table<\/a>/)
    assert.doesNotMatch(rootPanel, />Guides<\/h2>/)
    assert.match(rootPanel, /href="\/start-here\/"/)
    assert.match(rootPanel, /href="\/api\/"[^>]*>API Reference/)
  })

  it('uses one active Docs link in the primary navigation', async () => {
    let response = await defaultRouter.fetch(new Request('http://localhost/start-here/'))
    assert.equal(response.status, 200)
    let html = await response.text()
    let primaryNavigation = /<nav aria-label="Primary".*?<\/nav>/s.exec(html)?.[0] ?? ''

    assert.match(primaryNavigation, /href="\/" aria-current="location"[^>]*>Docs<\/a>/)
    assert.equal(primaryNavigation.match(/>Docs<\/a>/g)?.length, 1)
    assert.doesNotMatch(primaryNavigation, />Guides<\/a>/)
  })

  it('serves site-specific and shared static assets at root URLs', async () => {
    let [siteResponse, sharedResponse] = await Promise.all([
      defaultRouter.fetch(new Request('http://localhost/favicon.ico')),
      defaultRouter.fetch(new Request('http://localhost/favicon.svg')),
    ])

    assert.equal(siteResponse.status, 200)
    assert.ok((await siteResponse.arrayBuffer()).byteLength > 0)
    assert.equal(sharedResponse.status, 200)
    assert.match(sharedResponse.headers.get('Content-Type') ?? '', /image\/svg\+xml/)
    assert.match(await sharedResponse.text(), /<svg width="144"/)
  })

  it('serves only public browser modules from the asset URL space', async () => {
    let [publicResponse, privateResponse] = await Promise.all([
      defaultRouter.fetch(new Request('http://localhost/_assets/app/actions/public/entry.tsx')),
      defaultRouter.fetch(new Request('http://localhost/_assets/app/actions/controller.tsx')),
    ])
    assert.equal(publicResponse.status, 200)
    assert.equal(privateResponse.status, 404)
  })

  it('serves an existing prerendered Pagefind asset in development', async (t) => {
    let pagefindAssetsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'remix-docs-pagefind-'))
    t.after(() => fs.rm(pagefindAssetsDir, { recursive: true, force: true }))
    await fs.writeFile(
      path.join(pagefindAssetsDir, 'pagefind-component-ui.js'),
      'export const search = true\n',
    )
    let router = createDocsRouter({ assetServer, pagefindAssetsDir })

    let response = await router.fetch(
      new Request('http://localhost/_assets/pagefind/pagefind-component-ui.js'),
    )

    assert.equal(response.status, 200)
    assert.match(response.headers.get('Content-Type') ?? '', /javascript/)
    assert.equal(await response.text(), 'export const search = true\n')
  })

  it('returns 204 and warns for a Pagefind asset that has not been prerendered', async (t) => {
    let pagefindAssetsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'remix-docs-pagefind-'))
    t.after(() => fs.rm(pagefindAssetsDir, { recursive: true, force: true }))
    let warn = t.mock.method(console, 'warn', () => {})
    let router = createDocsRouter({ assetServer, pagefindAssetsDir })

    let response = await router.fetch(
      new Request('http://localhost/_assets/pagefind/pagefind-component-ui.js'),
    )

    assert.equal(response.status, 204)
    assert.equal(warn.mock.callCount(), 1)
    assert.deepEqual(warn.mock.calls[0].arguments, [
      '[WARN] Pagefind asset not found: /_assets/pagefind/pagefind-component-ui.js',
    ])
  })
})

describe('getApiRouteHref()', () => {
  it('ignores external and protocol-relative hrefs', () => {
    assert.equal(getApiRouteHref('https://example.com/Accept'), undefined)
    assert.equal(getApiRouteHref('//example.com/remix/router'), undefined)
  })

  it('normalizes docs and import-path hrefs while preserving files, queries, and hashes', () => {
    assert.equal(
      getApiRouteHref('/api/headers/accept/class/Accept.md?tab=docs#example'),
      '/api/headers/accept/class/Accept.md?tab=docs#example',
    )
    assert.equal(getApiRouteHref('/api/ui/tabs'), '/api/ui/tabs/')
    assert.equal(getApiRouteHref('/remix/router/type/Route'), '/api/router/type/Route/')
    assert.equal(getApiRouteHref('/remix-run/ui/tabs/'), '/api/ui/tabs/')
    assert.equal(getApiRouteHref('/remix/'), '/api/remix/')
    assert.equal(
      getApiRouteHref('/remix/example/function/overview'),
      '/api/example/function/overview/',
    )
  })
})

describe('buildRegistry()', () => {
  it('nests import paths into menus and lists runtime exports before types', () => {
    let registry = buildRegistry([
      packageFile('remix/data-table'),
      packageFile('remix/data-table/migrations'),
      packageFile('remix/data-table/migrations/node'),
      packageFile('remix/data-table/mysql'),
      apiFile('remix/data-table', 'function', 'query'),
      apiFile('remix/data-table', 'class', 'Database'),
      apiFile('remix/data-table', 'type', 'AnyTable'),
      packageFile('remix/middleware/cors'),
      packageFile('remix'),
    ])

    assert.deepEqual(registry.packages.map(summarizeNavNode), [
      {
        label: 'data-table',
        home: 'data-table',
        pages: [
          'data-table/class/Database',
          'data-table/function/query',
          'data-table/type/AnyTable',
        ],
        children: [
          {
            label: 'data-table/migrations',
            home: 'data-table/migrations',
            pages: [],
            children: [
              {
                label: 'data-table/migrations/node',
                home: 'data-table/migrations/node',
                pages: [],
                children: [],
              },
            ],
          },
          { label: 'data-table/mysql', home: 'data-table/mysql', pages: [], children: [] },
        ],
      },
      {
        label: 'middleware',
        home: 'middleware',
        pages: [],
        children: [{ label: 'middleware/cors', home: 'middleware/cors', pages: [], children: [] }],
      },
    ])
    assert.equal(registry.pages.middleware.path, '/api/middleware/')
    assert.deepEqual(
      getNavChain(registry, registry.pages['data-table/migrations/node'].navId).map(
        (node) => node.label,
      ),
      ['data-table', 'data-table/migrations', 'data-table/migrations/node'],
    )
    assert.equal(registry.pages.remix.navId, undefined)
  })

  it('formats sidebar labels for functions as calls and components as elements', () => {
    let registry = buildRegistry([
      apiFile('remix/component', 'function', 'css'),
      apiFile('remix/component', 'function', 'Frame'),
      apiFile('remix/component', 'class', 'Database'),
    ])

    assert.equal(registry.pages['component/function/css'].navLabel, 'css()')
    assert.equal(registry.pages['component/function/Frame'].navLabel, '<Frame>')
    assert.equal(registry.pages['component/class/Database'].navLabel, 'Database')
  })
})

type NavNodeSummary = { label: string; home: string; pages: string[]; children: NavNodeSummary[] }

function summarizeNavNode(node: NavNode): NavNodeSummary {
  return {
    label: node.label,
    home: node.homePageId,
    pages: node.pageIds,
    children: node.children.map(summarizeNavNode),
  }
}

function packageFile(pkg: string): DocFile {
  return {
    kind: 'package',
    path: '',
    type: 'package',
    name: pkg,
    package: pkg,
    urlPath: getDocsUrlPath(pkg),
  }
}

function apiFile(pkg: string, type: 'class' | 'function' | 'type', name: string): DocFile {
  return {
    kind: 'api',
    path: '',
    type,
    name,
    package: pkg,
    urlPath: getDocsUrlPath(`${pkg}/${type}/${name}`),
  }
}
