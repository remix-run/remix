import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import type { TestContext } from '@remix-run/test'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import * as fs from 'node:fs/promises'
import * as http from 'node:http'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { watch, type FSWatcher } from 'chokidar'
import { createAssetServer, type AssetServer } from '../src/assets.ts'
import type { HmrPayload } from '../src/lib/hmr.ts'

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const workspaceDir = path.resolve(packageDir, '../..')
const nodeHmrImportUrl = pathToFileURL(
  path.resolve(workspaceDir, 'packages/node-hmr/src/index.ts'),
).href
const fetchProxyImportUrl = pathToFileURL(
  path.resolve(workspaceDir, 'packages/fetch-proxy/src/index.ts'),
).href
const nodeFetchServerImportUrl = pathToFileURL(
  path.resolve(workspaceDir, 'packages/node-fetch-server/src/index.ts'),
).href
const nodeTsxImportUrl = pathToFileURL(
  path.resolve(workspaceDir, 'packages/node-tsx/src/index.ts'),
).href
const isBun = typeof process.versions.bun === 'string'
const consoleMessageTimeout = 10_000
const hmrConnectionTimeout = 15_000

describe('asset server HMR', () => {
  it('cancels the HMR connection wait when navigation fails', async (t) => {
    let fixture = await createHmrFixture()

    let page = await t.serve(await createHmrTestServer(fixture))
    t.after(fixture.close)
    await page.route('**/*', (route) => route.abort())
    await assert.rejects(navigateToHmrPage(page))
  })

  it('updates transitive dependencies of an accepted browser module', async (t) => {
    let fixture = await createHmrFixture()
    await write(
      fixture.rootDir,
      'app/counter.ts',
      getCounterModuleSource({
        buttonPrefixImport: './button-prefix.ts',
        buttonText: 'Increment',
      }),
    )
    await write(
      fixture.rootDir,
      'app/button-prefix.ts',
      [
        "import { buttonPrefix as leafButtonPrefix } from './button-prefix-leaf.ts'",
        'export const buttonPrefix = leafButtonPrefix',
        '',
      ].join('\n'),
    )
    await write(
      fixture.rootDir,
      'app/button-prefix-leaf.ts',
      "export const buttonPrefix = 'Before: '\n",
    )

    let page = await t.serve(await createHmrTestServer(fixture))
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await waitForText(page, '[data-testid="increment"]', 'Before: Increment')
    await page.locator('[data-testid="field"]').fill('hello')

    await write(
      fixture.rootDir,
      'app/button-prefix-leaf.ts',
      "export const buttonPrefix = 'After: '\n",
    )

    await waitForText(page, '[data-testid="increment"]', 'After: Increment')
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), 'hello')
  })

  it('updates every dependency path through a diamond-shaped browser module graph', async (t) => {
    let fixture = await createHmrFixture()
    await write(
      fixture.rootDir,
      'app/counter.ts',
      getCounterModuleSource({
        buttonPrefixImport: './button-prefix.ts',
        buttonText: 'Increment',
      }),
    )
    await write(
      fixture.rootDir,
      'app/button-prefix.ts',
      [
        "import { left } from './left.ts'",
        "import { right } from './right.ts'",
        '',
        'export const buttonPrefix = `${left} ${right}: `',
        '',
      ].join('\n'),
    )
    await write(
      fixture.rootDir,
      'app/left.ts',
      ["import { shared } from './shared.ts'", 'export const left = shared', ''].join('\n'),
    )
    await write(
      fixture.rootDir,
      'app/right.ts',
      ["import { shared } from './shared.ts'", 'export const right = shared', ''].join('\n'),
    )
    await write(fixture.rootDir, 'app/shared.ts', "export const shared = 'Before'\n")

    let page = await t.serve(await createHmrTestServer(fixture))
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await waitForText(page, '[data-testid="increment"]', 'Before Before: Increment')
    await page.locator('[data-testid="field"]').fill('hello')

    await write(fixture.rootDir, 'app/shared.ts', "export const shared = 'After'\n")

    await waitForText(page, '[data-testid="increment"]', 'After After: Increment')
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), 'hello')
  })

  it('updates an accepting importer when an optimized barrel import is retargeted', async (t) => {
    let fixture = await createHmrFixture({ counterBarrelHmrBoundary: true })
    t.after(fixture.close)

    let page = await t.serve(await createHmrTestServer(fixture))
    await navigateToHmrPage(page)
    await waitForText(page, '[data-testid="increment"]', 'Increment')
    await page.locator('[data-testid="field"]').fill('keep me')

    await write(
      fixture.rootDir,
      'app/counter-next.ts',
      getCounterModuleSource({ buttonText: 'Retargeted through barrel' }),
    )
    await write(
      fixture.rootDir,
      'app/counter-inner.ts',
      "export { renderCounter } from './counter-next.ts'\n",
    )

    await waitForText(page, '[data-testid="increment"]', 'Retargeted through barrel')
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), 'keep me')
  })

  it('updates an accepting importer when a skipped barrel enters the served graph', async (t) => {
    let fixture = await createHmrFixture({ counterBarrelHmrBoundary: true })
    t.after(fixture.close)

    let page = await t.serve(await createHmrTestServer(fixture))
    await navigateToHmrPage(page)
    await waitForText(page, '[data-testid="increment"]', 'Increment')
    await page.locator('[data-testid="field"]').fill('keep me')

    await write(
      fixture.rootDir,
      'app/counter-barrel.ts',
      [
        "import { renderCounter as render } from './counter-inner.ts'",
        'export function renderCounter() {',
        '  render()',
        `  document.querySelector('[data-testid="increment"]')!.textContent = 'Wrapped'`,
        '}',
        '',
      ].join('\n'),
    )

    await waitForText(page, '[data-testid="increment"]', 'Wrapped')
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), 'keep me')
  })

  it('updates an accepting importer when a served barrel becomes skippable', async (t) => {
    let fixture = await createHmrFixture({ counterBarrelHmrBoundary: true })
    t.after(fixture.close)
    await write(
      fixture.rootDir,
      'app/counter-barrel.ts',
      [
        "import { renderCounter as render } from './counter-inner.ts'",
        'export function renderCounter() {',
        '  render()',
        `  document.querySelector('[data-testid="increment"]')!.textContent = 'Wrapped'`,
        '}',
        '',
      ].join('\n'),
    )

    let page = await t.serve(await createHmrTestServer(fixture))
    await navigateToHmrPage(page)
    await waitForText(page, '[data-testid="increment"]', 'Wrapped')
    await page.locator('[data-testid="field"]').fill('keep me')

    await write(
      fixture.rootDir,
      'app/counter-barrel.ts',
      "export { renderCounter } from './counter-inner.ts'\n",
    )

    await waitForText(page, '[data-testid="increment"]', 'Increment')
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), 'keep me')
  })

  it('loads the current version when an updated module is requested later as an entry', async (t) => {
    let fixture = await createHmrFixture({ counterBareImport: true })
    let entryPath = path.join(fixture.rootDir, 'app/entry.tsx')
    let entrySource = await fs.readFile(entryPath, 'utf-8')
    await writeFileAtomically(entryPath, `import './hmr-consumer.ts'\n${entrySource}`)
    let sharedPath = path.join(fixture.rootDir, 'app/shared.ts')
    await write(fixture.rootDir, 'app/shared.ts', "export const value = 'before'")
    await write(fixture.rootDir, 'app/package.json', JSON.stringify({ sideEffects: false }))
    await write(fixture.rootDir, 'app/shared-barrel.ts', "export { value } from './shared.ts'")
    let hmrConsumerPath = path.join(fixture.rootDir, 'app/hmr-consumer.ts')
    await writeFileAtomically(
      hmrConsumerPath,
      [
        "import { value } from './shared.ts'",
        'document.body.dataset.hmrValue = value',
        "if (import.meta.hot) import.meta.hot.accept('./shared.ts', module => {",
        '  document.body.dataset.hmrValue = module?.value',
        '})',
      ].join('\n'),
    )
    let lateEntryPath = path.join(fixture.rootDir, 'app/late.ts')
    await write(
      fixture.rootDir,
      'app/late.ts',
      [
        "import { value } from './shared-barrel.ts'",
        'document.body.dataset.lateValue = value',
      ].join('\n'),
    )
    let server = await createHmrTestServer(fixture)
    let initialEntry = await server.getScriptEntry(entryPath)
    let page = await t.serve(server)
    t.after(fixture.close)
    await navigateToHmrPage(page)
    assert.equal(await page.locator('body').getAttribute('data-hmr-value'), 'before')
    await waitForText(page, '[data-testid="increment"]', 'Package: Increment')
    let installedImportMap = await page.locator('script[type="importmap"]').textContent()
    assert.ok(installedImportMap)
    assert.deepEqual(JSON.parse(installedImportMap), initialEntry.importMap)
    assert.deepEqual(JSON.parse(installedImportMap).scopes['/assets/app/'], {
      'test-package': '/assets/app/test-package.ts',
    })

    await writeFileAtomically(sharedPath, "export const value = 'after'")
    await page.locator('body[data-hmr-value="after"]').waitFor()

    let currentEntry = await server.getScriptEntry(entryPath)
    assert.deepEqual(currentEntry.importMap, initialEntry.importMap)
    assert.doesNotMatch(JSON.stringify(currentEntry.importMap), /[?&]t=/)
    assert.equal(await page.locator('script[type="importmap"]').textContent(), installedImportMap)

    let updatedEntry = await server.getScriptEntry(sharedPath)
    assert.match(updatedEntry.href, /\/shared\.ts\?t=\d+$/)
    assert.ok(updatedEntry.preloads.includes(updatedEntry.href))

    let updatedBoundaryEntry = await server.getScriptEntry(hmrConsumerPath)
    assert.match(updatedBoundaryEntry.href, /\/hmr-consumer\.ts\?t=\d+$/)
    assert.ok(updatedBoundaryEntry.preloads.includes(updatedBoundaryEntry.href))

    await writeFileAtomically(sharedPath, "export const value = 'after again'")
    await page.locator('body[data-hmr-value="after again"]').waitFor()

    let latestEntry = await server.getScriptEntry(sharedPath)
    assert.match(latestEntry.href, /\/shared\.ts\?t=\d+$/)
    assert.notEqual(latestEntry.href, updatedEntry.href)
    assert.ok(latestEntry.preloads.includes(latestEntry.href))

    let latestBoundaryEntry = await server.getScriptEntry(hmrConsumerPath)
    assert.match(latestBoundaryEntry.href, /\/hmr-consumer\.ts\?t=\d+$/)
    assert.notEqual(latestBoundaryEntry.href, updatedBoundaryEntry.href)
    assert.ok(latestBoundaryEntry.preloads.includes(latestBoundaryEntry.href))
    assert.deepEqual(latestBoundaryEntry.importMap, updatedBoundaryEntry.importMap)
    assert.doesNotMatch(JSON.stringify(latestBoundaryEntry.importMap), /[?&]t=/)

    let lateEntry = await server.getScriptEntry(lateEntryPath)
    assert.match(lateEntry.href, /\/late\.ts$/)
    assert.ok(lateEntry.preloads.includes(latestEntry.href))
    assert.doesNotMatch(JSON.stringify(lateEntry.importMap), /[?&]t=/)
    let lateEntrySource = await fetch(new URL(lateEntry.href, server.baseUrl)).then((response) =>
      response.text(),
    )
    assert.ok(lateEntrySource.includes(latestEntry.href))
    assert.doesNotMatch(lateEntrySource, /shared-barrel\.ts/)
    await page.evaluate(async (href) => import(href), lateEntry.href)
    assert.equal(await page.locator('body').getAttribute('data-late-value'), 'after again')
  })

  it('evaluates updated side-effect modules once through optimized barrel imports', async (t) => {
    let fixture = await createHmrFixture()
    let entryPath = path.join(fixture.rootDir, 'app/entry.tsx')
    let entrySource = await fs.readFile(entryPath, 'utf-8')
    await writeFileAtomically(entryPath, `import './hmr-consumer.ts'\n${entrySource}`)
    await write(
      fixture.rootDir,
      'app/package.json',
      JSON.stringify({ sideEffects: ['./shared.ts'] }),
    )
    let sharedSource = [
      'document.body.dataset.sharedEvaluations = String(',
      '  Number(document.body.dataset.sharedEvaluations ?? 0) + 1,',
      ')',
      "export const shared = 'before'",
    ].join('\n')
    await write(fixture.rootDir, 'app/shared.ts', sharedSource)
    await write(fixture.rootDir, 'app/unused.ts', "import './shared.ts'\nexport const unused = 0")
    await write(
      fixture.rootDir,
      'app/value.ts',
      "import { shared } from './shared.ts'\nexport const value = shared",
    )
    await write(
      fixture.rootDir,
      'app/shared-barrel.ts',
      "export { unused } from './unused.ts'\nexport { value } from './value.ts'",
    )
    await write(
      fixture.rootDir,
      'app/hmr-consumer.ts',
      [
        "import { value } from './shared-barrel.ts'",
        'document.body.dataset.hmrValue = value',
        'if (import.meta.hot) import.meta.hot.accept()',
      ].join('\n'),
    )
    let lateEntryPath = path.join(fixture.rootDir, 'app/late.ts')
    await write(
      fixture.rootDir,
      'app/late.ts',
      "import { value } from './shared-barrel.ts'\ndocument.body.dataset.lateValue = value",
    )

    let server = await createHmrTestServer(fixture)
    let page = await t.serve(server)
    t.after(fixture.close)
    await navigateToHmrPage(page)
    assert.equal(await page.locator('body').getAttribute('data-hmr-value'), 'before')
    assert.equal(await page.locator('body').getAttribute('data-shared-evaluations'), '1')

    let accepted = waitForConsoleMessage(
      page,
      '[remix] HMR accepted update /assets/app/hmr-consumer.ts',
    )
    await write(fixture.rootDir, 'app/shared.ts', sharedSource.replace("'before'", "'after'"))
    await page.locator('body[data-hmr-value="after"]').waitFor()
    await accepted
    assert.equal(await page.locator('body').getAttribute('data-shared-evaluations'), '2')

    let lateEntry = await server.getScriptEntry(lateEntryPath)
    let lateEntrySource = await fetch(new URL(lateEntry.href, server.baseUrl)).then((response) =>
      response.text(),
    )
    // A removed branch reaches shared.ts before value.ts, so the optimiser must emit this
    // side-effect-only import as well as the named import of value.ts.
    assert.ok(lateEntrySource.includes('import "/assets/app/shared.ts'))
    assert.doesNotMatch(lateEntrySource, /shared-barrel\.ts|unused\.ts/)
    await page.evaluate(async (href) => import(href), lateEntry.href)
    assert.equal(await page.locator('body').getAttribute('data-late-value'), 'after')
    assert.equal(await page.locator('body').getAttribute('data-shared-evaluations'), '2')

    // A new document has neither URL cached, so inconsistent import URLs would execute shared.ts
    // twice rather than silently reuse its pre-update instance.
    await navigateToHmrPage(page)
    assert.equal(await page.locator('body').getAttribute('data-hmr-value'), 'after')
    assert.equal(await page.locator('body').getAttribute('data-shared-evaluations'), '1')
  })

  it('recovers an accepted browser module after a failed transform is fixed', async (t) => {
    let fixture = await createHmrFixture()

    let server = await createHmrTestServer(fixture)
    let page = await t.serve(server)
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await waitForText(page, '[data-testid="count"]', 'Count: 3')
    await page.locator('[data-testid="field"]').fill('hello')

    let failed = waitForConsoleMessage(page, '[remix] HMR update failed')
    await write(fixture.rootDir, 'app/counter.ts', 'export const broken = "\n')
    await failed

    await write(
      fixture.rootDir,
      'app/counter.ts',
      getCounterModuleSource({ buttonText: 'Increment after recovery' }),
    )

    await waitForText(page, '[data-testid="increment"]', 'Increment after recovery')
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), 'hello')
  })

  it('resolves bare imports from timestamped browser module updates through import map scopes', async (t) => {
    let fixture = await createHmrFixture({ counterBareImport: true })

    let page = await t.serve(await createHmrTestServer(fixture))
    t.after(fixture.close)
    let documentResponse = await navigateToHmrPage(page)
    assert.ok(documentResponse)
    assert.equal(documentResponse.status(), 200, await documentResponse.text())
    await waitForText(page, '[data-testid="increment"]', 'Package: Increment')
    await page.locator('[data-testid="field"]').fill('hello')

    let importMap = await page.locator('script[type="importmap"]').textContent()
    assert.ok(importMap)
    assert.deepEqual(JSON.parse(importMap).scopes['/assets/app/'], {
      'test-package': '/assets/app/test-package.ts',
    })

    let updatedModuleRequest = page.waitForResponse((response) => {
      let url = new URL(response.url())
      return url.pathname === '/assets/app/counter.ts' && url.searchParams.has('t')
    })
    await write(
      fixture.rootDir,
      'app/counter.ts',
      getCounterModuleSource({
        bareImport: true,
        buttonText: 'Increment via HMR',
      }),
    )

    assert.equal((await updatedModuleRequest).status(), 200)
    await waitForText(page, '[data-testid="increment"]', 'Package: Increment via HMR')
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), 'hello')
  })

  it('installs a new bare import mapping before applying a browser module update', async (t) => {
    let fixture = await createHmrFixture({ counterBareImportConfigured: true })

    let server = await createHmrTestServer(fixture)
    let page = await t.serve(server)
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await waitForText(page, '[data-testid="increment"]', 'Increment')
    await page.locator('[data-testid="field"]').fill('hello')
    assert.equal(await page.locator('script[type="importmap"]').count(), 1)

    let firstAccepted = waitForConsoleMessage(
      page,
      '[remix] HMR accepted update /assets/app/counter.ts',
    )
    await write(
      fixture.rootDir,
      'app/counter.ts',
      getCounterModuleSource({
        bareImport: true,
        buttonText: 'Increment via new package',
      }),
    )

    await waitForText(page, '[data-testid="increment"]', 'Package: Increment via new package')
    await firstAccepted
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), 'hello')
    assert.equal(await page.locator('script[type="importmap"]').count(), 2)

    let secondAccepted = waitForConsoleMessage(
      page,
      '[remix] HMR accepted update /assets/app/counter.ts',
    )
    await write(
      fixture.rootDir,
      'app/counter.ts',
      getCounterModuleSource({
        bareImport: true,
        buttonText: 'Increment via existing package mapping',
      }),
    )

    await waitForText(
      page,
      '[data-testid="increment"]',
      'Package: Increment via existing package mapping',
    )
    await secondAccepted
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), 'hello')
    assert.equal(await page.locator('script[type="importmap"]').count(), 2)
  })

  it('uses the startup managed import map nonce for HMR import maps', async (t) => {
    await assertHmrImportMapNonce(t, 'import-map')
  })

  it('uses the startup document metadata nonce for HMR import maps', async (t) => {
    await assertHmrImportMapNonce(t, 'meta')
  })

  it('applies updates with new import map entries', async (t) => {
    let fixture = await createHmrFixture({ counterBareImportConfigured: true })

    let page = await t.serve(await createHmrTestServer(fixture))
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await waitForText(page, '[data-testid="increment"]', 'Increment')
    await page.locator('[data-testid="field"]').fill('hello')

    let accepted = waitForConsoleMessage(page, '[remix] HMR accepted update /assets/app/counter.ts')
    await write(
      fixture.rootDir,
      'app/counter.ts',
      getCounterModuleSource({
        bareImport: true,
        buttonText: 'Increment via new package',
      }),
    )

    await waitForText(page, '[data-testid="increment"]', 'Package: Increment via new package')
    await accepted
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), 'hello')
    assert.equal(await page.locator('script[type="importmap"]').count(), 2)
  })

  it('installs mappings for a new transitive browser module graph before applying an update', async (t) => {
    let fixture = await createHmrFixture({ counterBareImportConfigured: true })

    let page = await t.serve(await createHmrTestServer(fixture))
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await waitForText(page, '[data-testid="increment"]', 'Increment')
    await page.locator('[data-testid="field"]').fill('hello')
    assert.equal(await page.locator('script[type="importmap"]').count(), 1)

    await write(
      fixture.rootDir,
      'app/counter.ts',
      getCounterModuleSource({
        buttonPrefixImport: './feature.ts',
        buttonText: 'Increment via new feature',
      }),
    )

    await waitForText(page, '[data-testid="increment"]', 'Feature: Increment via new feature')
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), 'hello')
    assert.equal(await page.locator('script[type="importmap"]').count(), 2)
  })

  it('logs and reloads when an update conflicts with a removed late import map', async (t) => {
    let fixture = await createHmrFixture({ counterBareImportConfigured: true })

    let page = await t.serve(await createHmrTestServer(fixture))
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await waitForText(page, '[data-testid="increment"]', 'Increment')
    await page.locator('[data-testid="field"]').fill('reload me')
    await page.evaluate(async () => {
      let script = document.createElement('script')
      script.type = 'importmap'
      script.textContent = JSON.stringify({
        scopes: {
          '/assets/app/': {
            'test-package': '/assets/app/test-package-next.ts',
          },
        },
      })
      // Mutation observers are notified in creation order, so this one runs after the HMR
      // runtime's observer has recorded the appended import map.
      let observed = new Promise((resolve) => {
        new MutationObserver(resolve).observe(document.head, { childList: true })
      })
      document.head.appendChild(script)
      await observed
      script.remove()
    })

    let warned = waitForConsoleMessage(
      page,
      '[remix] HMR reloading page after import map conflict for "test-package" in scope "/assets/app/"',
    )
    let reloaded = waitForNavigation(page)
    await write(
      fixture.rootDir,
      'app/counter.ts',
      getCounterModuleSource({
        bareImport: true,
        buttonText: 'Increment after import map conflict',
      }),
    )

    await warned
    await reloaded
    await waitForText(
      page,
      '[data-testid="increment"]',
      'Package: Increment after import map conflict',
    )
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), '')
  })

  it('logs and reloads when an update conflicts with a mutated import map', async (t) => {
    let fixture = await createHmrFixture({
      conflictingInitialBareImport: true,
      counterBareImportConfigured: true,
    })

    let page = await t.serve(await createHmrTestServer(fixture))
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await waitForText(page, '[data-testid="increment"]', 'Increment')
    await page.locator('[data-testid="field"]').fill('reload me')
    await page.locator('script[type="importmap"]').evaluate((script) => {
      script.textContent = (script.textContent ?? '').replace(
        '/assets/app/test-package-next.ts',
        '/assets/app/test-package.ts',
      )
    })

    let warned = waitForConsoleMessage(
      page,
      '[remix] HMR reloading page after import map conflict for "test-package" in scope "/assets/app/"',
    )
    let reloaded = waitForNavigation(page)
    await write(
      fixture.rootDir,
      'app/counter.ts',
      getCounterModuleSource({
        bareImport: true,
        buttonText: 'Increment after import map conflict',
      }),
    )

    await warned
    await reloaded
    await waitForText(
      page,
      '[data-testid="increment"]',
      'Package: Increment after import map conflict',
    )
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), '')
  })

  it('updates bare dependencies accepted through import map scopes', async (t) => {
    let fixture = await createHmrFixture({ counterBareImport: true })

    let page = await t.serve(await createHmrTestServer(fixture))
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await waitForText(page, '[data-testid="increment"]', 'Package: Increment')
    await page.locator('[data-testid="field"]').fill('hello')

    let updatedDependencyRequest = page.waitForResponse((response) => {
      let url = new URL(response.url())
      return url.pathname === '/assets/app/test-package.ts' && url.searchParams.has('t')
    })
    await write(
      fixture.rootDir,
      'app/test-package.ts',
      `export const buttonPrefix = 'Updated package: '\n`,
    )

    assert.equal((await updatedDependencyRequest).status(), 200)
    await waitForText(page, '[data-testid="increment"]', 'Updated package: Increment')
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), 'hello')
  })

  it('reloads when tsconfig metadata changes an installed import map', async (t) => {
    let fixture = await createHmrFixture({ counterBareImport: true })

    let page = await t.serve(await createHmrTestServer(fixture))
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await waitForText(page, '[data-testid="increment"]', 'Package: Increment')
    await page.locator('[data-testid="field"]').fill('reload me')

    let reloaded = waitForNavigation(page)
    await write(
      fixture.rootDir,
      'tsconfig.json',
      JSON.stringify(getHmrTsconfig('./app/test-package-next.ts')),
    )

    await reloaded
    await waitForText(page, '[data-testid="increment"]', 'Updated package: Increment')
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), '')
  })

  it('reloads when package metadata changes an installed import map', async (t) => {
    let fixture = await createHmrFixture({ counterPackageImport: true })

    let page = await t.serve(await createHmrTestServer(fixture))
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await waitForText(page, '[data-testid="increment"]', 'Package: Increment')
    await page.locator('[data-testid="field"]').fill('reload me')

    let reloaded = waitForNavigation(page)
    await write(
      fixture.rootDir,
      'app/node_modules/test-package/package.json',
      JSON.stringify(getHmrPackageJson('./next.ts')),
    )

    await reloaded
    await waitForText(page, '[data-testid="increment"]', 'Updated package: Increment')
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), '')
  })

  it('reloads a preloaded entry when an accepted dependency export is added', async (t) => {
    let fixture = await createHmrFixture({ preloadScripts: true })

    let page = await t.serve(await createHmrTestServer(fixture))
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await page.locator('[data-testid="field"]').fill('typed before reload')

    let reloaded = waitForNavigation(page)
    await write(
      fixture.rootDir,
      'app/counter.ts',
      getCounterModuleSource({
        buttonText: 'Increment after reload',
        extraExports: ['export const loader = () => new Response("ok")', ''].join('\n'),
      }),
    )

    await reloaded
    await waitForText(page, '[data-testid="increment"]', 'Increment after reload')
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), '')
  })

  it('reloads the page when an accepted browser module export is removed', async (t) => {
    let fixture = await createHmrFixture({
      counterExtraExports: 'export const foo = true\n',
    })

    let page = await t.serve(await createHmrTestServer(fixture))
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await page.locator('[data-testid="field"]').fill('typed before reload')

    let reloaded = waitForNavigation(page)
    await write(
      fixture.rootDir,
      'app/counter.ts',
      getCounterModuleSource({
        buttonText: 'Increment after export removal',
      }),
    )

    await reloaded
    await waitForText(page, '[data-testid="increment"]', 'Increment after export removal')
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), '')
  })

  it('reloads the page when an accepted browser module export changes', async (t) => {
    let fixture = await createHmrFixture({
      counterExtraExports: 'export const foo = true\n',
    })

    let page = await t.serve(await createHmrTestServer(fixture))
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await page.locator('[data-testid="field"]').fill('typed before reload')

    let reloaded = waitForNavigation(page)
    await write(
      fixture.rootDir,
      'app/counter.ts',
      getCounterModuleSource({
        buttonText: 'Increment after export change',
        extraExports: 'export const foo = false\n',
      }),
    )

    await reloaded
    await waitForText(page, '[data-testid="increment"]', 'Increment after export change')
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), '')
  })

  it('updates accepted browser modules when runtime exports are strictly equal', async (t) => {
    let fixture = await createHmrFixture({
      counterExtraExports: ["import { foo } from './stable.ts'", 'export { foo }', ''].join('\n'),
    })
    await write(fixture.rootDir, 'app/stable.ts', 'export const foo = {}\n')

    let page = await t.serve(await createHmrTestServer(fixture))
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await page.locator('[data-testid="field"]').fill('typed before update')

    await write(
      fixture.rootDir,
      'app/counter.ts',
      getCounterModuleSource({
        buttonText: 'Increment with stable export',
        extraExports: ["import { foo } from './stable.ts'", 'export { foo }', ''].join('\n'),
      }),
    )

    await waitForText(page, '[data-testid="increment"]', 'Increment with stable export')
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), 'typed before update')
  })

  it('reloads the page when an accepted browser module object export is recreated', async (t) => {
    let fixture = await createHmrFixture({
      counterExtraExports: 'export const foo = {}\n',
    })

    let page = await t.serve(await createHmrTestServer(fixture))
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await page.locator('[data-testid="field"]').fill('typed before reload')

    let reloaded = waitForNavigation(page)
    await write(
      fixture.rootDir,
      'app/counter.ts',
      getCounterModuleSource({
        buttonText: 'Increment after object export',
        extraExports: 'export const foo = {}\n',
      }),
    )

    await reloaded
    await waitForText(page, '[data-testid="increment"]', 'Increment after object export')
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), '')
  })

  it('bubbles browser runtime invalidation to accepting importers', async (t) => {
    let fixture = await createHmrFixture({
      browserInvalidationFixture: {
        message: 'Browser: before',
        parentAccepts: true,
      },
    })

    let page = await t.serve(await createHmrTestServer(fixture))
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await waitForText(page, '[data-testid="browser-message"]', 'Browser: before')
    await page.locator('[data-testid="field"]').fill('typed before update')

    await writeBrowserInvalidationMessage(fixture.rootDir, 'Browser: after')

    await waitForText(page, '[data-testid="browser-message"]', 'Browser: after')
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), 'typed before update')
  })

  it('disposes accepted browser dependencies that are not HMR boundaries', async (t) => {
    let fixture = await createHmrFixture({
      browserInvalidationFixture: {
        message: 'Browser: before',
        messageAccepts: false,
        parentAccepts: true,
        trackDependencyDispose: true,
      },
    })

    let page = await t.serve(await createHmrTestServer(fixture))
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await waitForText(page, '[data-testid="browser-message"]', 'Browser: before')

    await writeBrowserInvalidationMessage(fixture.rootDir, 'Browser: after', {
      messageAccepts: false,
      trackDependencyDispose: true,
    })

    await waitForText(page, '[data-testid="browser-message"]', 'Browser: after')
    let events = await page.evaluate(
      () => (window as unknown as { __remixHmrEvents?: string[] }).__remixHmrEvents,
    )
    assert.deepEqual(events, [
      'message eval: Browser: before',
      'message dispose: Browser: before',
      'message eval after dispose: Browser: before',
      'message eval: Browser: after',
      'parent accept: Browser: after',
    ])
  })

  it('reloads the page when browser runtime invalidation cannot bubble', async (t) => {
    let fixture = await createHmrFixture({
      browserInvalidationFixture: {
        message: 'Browser: before',
        parentAccepts: false,
      },
    })

    let page = await t.serve(await createHmrTestServer(fixture))
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await waitForText(page, '[data-testid="browser-message"]', 'Browser: before')
    await page.locator('[data-testid="field"]').fill('typed before reload')

    let reloaded = waitForNavigation(page)
    await writeBrowserInvalidationMessage(fixture.rootDir, 'Browser: after')

    await reloaded
    await waitForText(page, '[data-testid="browser-message"]', 'Browser: after')
    assert.equal(await page.locator('[data-testid="field"]').inputValue(), '')
  })

  it('updates a stylesheet after a failed HMR transform is fixed', async (t) => {
    let fixture = await createHmrFixture()

    let server = await createHmrTestServer(fixture)
    let page = await t.serve(server)
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await waitForComputedStyle(page, '[data-testid="increment"]', 'color', 'rgb(255, 0, 0)')
    await waitForComputedStyle(page, '[data-testid="increment"]', 'padding-top', '13px')

    let stylesheetPath = path.join(fixture.rootDir, 'app/styles.css')
    let failedStyleRequest = waitForStylesheetResponse(page, 500)
    await writeFileAtomically(stylesheetPath, 'body { background: url("foo); }\n')
    await failedStyleRequest

    await waitForStylesheetLinkCount(page, '/assets/app/styles.css', 1)
    await waitForComputedStyle(page, '[data-testid="increment"]', 'color', 'rgb(255, 0, 0)')

    // Sample padding-top on every frame until the fixed stylesheet applies.
    await page.evaluate(() => {
      let failures: string[] = []
      let done = new Promise<string[]>((resolve) => {
        requestAnimationFrame(function check() {
          let style = getComputedStyle(document.querySelector('[data-testid="increment"]')!)
          if (style.paddingTop !== '13px') failures.push(style.paddingTop)
          if (style.color === 'rgb(0, 0, 255)') resolve(failures)
          else requestAnimationFrame(check)
        })
      })
      Reflect.set(globalThis, '__paddingFailures', done)
    })
    let fixedStyleRequest = waitForStylesheetResponse(page, 200)
    await writeFileAtomically(
      stylesheetPath,
      '[data-testid="increment"] { color: blue; padding: 13px; }\n',
    )
    await fixedStyleRequest
    // Ensure there wasn't a flash of unstyled content
    let paddingFailures = page.evaluate(() => Reflect.get(globalThis, '__paddingFailures'))
    assert.deepEqual(await withFailureBound(paddingFailures, 'Timed out waiting for blue'), [])

    await waitForStylesheetLinkCount(page, '/assets/app/styles.css', 1)
    assert.equal(await getStylesheetLinkHasTimestamp(page, '/assets/app/styles.css'), true)
    await waitForComputedStyle(page, '[data-testid="increment"]', 'color', 'rgb(0, 0, 255)')
  })

  it('updates a linked stylesheet when an imported stylesheet changes', async (t) => {
    let fixture = await createHmrFixture()

    let page = await t.serve(await createHmrTestServer(fixture))
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await waitForComputedStyle(page, '[data-testid="increment"]', 'color', 'rgb(255, 0, 0)')

    let linkedStyleRequest = waitForStylesheetResponse(page, 200)
    let importedStyleRequest = waitForStylesheetResponse(page, 200, {
      pathname: '/assets/app/theme.css',
    })
    let updated = waitForConsoleMessage(
      page,
      '[remix] HMR updated stylesheet /assets/app/styles.css',
    )
    await writeFileAtomically(
      path.join(fixture.rootDir, 'app/theme.css'),
      '[data-testid="increment"] { color: green; padding: 13px; }\n',
    )
    await linkedStyleRequest
    await importedStyleRequest
    await updated

    await waitForStylesheetLinkCount(page, '/assets/app/styles.css', 1)
    assert.equal(await getStylesheetLinkHasTimestamp(page, '/assets/app/styles.css'), true)
    await waitForComputedStyle(page, '[data-testid="increment"]', 'color', 'rgb(0, 128, 0)')
  })

  it('ignores JavaScript updates for modules that are not loaded in the page', async (t) => {
    let fixture = await createHmrFixture()
    await write(fixture.rootDir, 'app/inactive.ts', getInactiveModuleSource('before'))

    let fixtureServer = await createHmrTestServer(fixture)
    let page = await t.serve(fixtureServer)
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await get(page, '/assets/app/inactive.ts')
    await page.locator('[data-testid="field"]').fill('typed before update')

    let updateSent = fixtureServer.waitForBrowserUpdate('/assets/app/inactive.ts')
    await write(fixture.rootDir, 'app/inactive.ts', getInactiveModuleSource('after'))
    await updateSent
    await applyLaterBrowserUpdate(page, fixture)

    assert.equal(await page.locator('[data-testid="field"]').inputValue(), 'typed before update')
    assertNoConsoleMessage(page, '[remix] HMR accepted update /assets/app/inactive.ts')
  })

  it('ignores CSS updates for stylesheets that are not present in the page', async (t) => {
    let fixture = await createHmrFixture()
    await write(fixture.rootDir, 'app/inactive.css', 'body { color: red; }\n')

    let fixtureServer = await createHmrTestServer(fixture)
    let page = await t.serve(fixtureServer)
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await get(page, '/assets/app/inactive.css')
    await page.locator('[data-testid="field"]').fill('typed before update')

    let updateSent = fixtureServer.waitForBrowserUpdate('/assets/app/inactive.css')
    await write(fixture.rootDir, 'app/inactive.css', 'body { color: blue; }\n')
    await updateSent
    await applyLaterBrowserUpdate(page, fixture)

    assert.equal(await page.locator('[data-testid="field"]').inputValue(), 'typed before update')
    assertNoConsoleMessage(page, '[remix] HMR updated stylesheet /assets/app/inactive.css')
    await waitForStylesheetLinkCount(page, '/assets/app/inactive.css', 0)
  })

  it(
    'does not refresh stylesheets after server updates from node-hmr',
    { skip: isBun && 'node-hmr requires Node.js loader hooks' },
    async (t) => {
      let fixture = await createNodeHmrFixture()
      let server: NodeHmrTestServer | undefined

      try {
        server = await startNodeHmrFixtureServer(fixture)
        let page = await serveNodeHmrFixture(t, server)
        await navigateToHmrPage(page)
        await waitForComputedStyle(page, '[data-testid="client-label"]', 'color', 'rgb(255, 0, 0)')

        let stylesheetRequests: string[] = []
        page.on('request', (request) => {
          let url = new URL(request.url())
          if (url.pathname === '/assets/app/styles.css' && url.searchParams.has('t')) {
            stylesheetRequests.push(request.url())
          }
        })
        let serverFrameReloaded = waitForConsoleMessage(page, 'Server frame reload complete')
        await write(
          fixture.rootDir,
          'server-side-effect.ts',
          `export const sideEffect = 'style-test'\n`,
        )
        // The runtime handles the server update after any queued browser updates, so a stylesheet
        // refresh caused by this update would have been requested before the frame reload finished.
        await serverFrameReloaded
        await server.waitForReady(1)

        assert.deepEqual(stylesheetRequests, [])
        await waitForStylesheetLinkCount(page, '/assets/app/styles.css', 1)
        await waitForComputedStyle(page, '[data-testid="client-label"]', 'color', 'rgb(255, 0, 0)')
        assert.equal(server.readyCount, 2)
      } finally {
        await server?.close()
        await fixture.close()
      }
    },
  )

  it('recovers failed stylesheet updates after the HMR event stream reconnects', async (t) => {
    let fixture = await createHmrFixture()

    let server = await createHmrTestServer(fixture)
    let page = await t.serve(server)
    t.after(fixture.close)
    await navigateToHmrPage(page)
    await waitForComputedStyle(page, '[data-testid="increment"]', 'color', 'rgb(255, 0, 0)')

    let stylesheetPath = path.join(fixture.rootDir, 'app/styles.css')

    let lostConnection = waitForConsoleMessage(page, '[remix] HMR connection lost')
    let reconnected = waitForConsoleMessage(page, '[remix] HMR connected')
    let failedStyleRequest = waitForStylesheetResponse(page, 500, { timeout: 15_000 })
    await server.stopAssets()
    await lostConnection
    await writeFileAtomically(stylesheetPath, 'body { background: url("foo); }\n')
    await server.startAssets()
    await Promise.all([reconnected, failedStyleRequest])

    await waitForStylesheetLinkCount(page, '/assets/app/styles.css', 1)
    await waitForComputedStyle(page, '[data-testid="increment"]', 'color', 'rgb(255, 0, 0)')

    lostConnection = waitForConsoleMessage(page, '[remix] HMR connection lost')
    reconnected = waitForConsoleMessage(page, '[remix] HMR connected')
    let fixedStyleRequest = waitForStylesheetResponse(page, 200, { timeout: 15_000 })
    await server.stopAssets()
    await lostConnection
    await writeFileAtomically(stylesheetPath, '[data-testid="increment"] { color: blue; }\n')
    await server.startAssets()
    await Promise.all([reconnected, fixedStyleRequest])

    await waitForStylesheetLinkCount(page, '/assets/app/styles.css', 1)
    await waitForComputedStyle(page, '[data-testid="increment"]', 'color', 'rgb(0, 0, 255)')
  })

  it(
    'handles browser module, stylesheet, and server updates through node-hmr',
    { skip: isBun && 'node-hmr requires Node.js loader hooks' },
    async (t) => {
      let fixture = await createNodeHmrFixture()
      let server: NodeHmrTestServer | undefined

      try {
        server = await startNodeHmrFixtureServer(fixture)
        let page = await serveNodeHmrFixture(t, server)
        await navigateToHmrPage(page)
        await waitForText(page, '[data-testid="server-message"]', 'Server: before')
        await waitForText(page, '[data-testid="client-label"]', 'Client: before')
        await waitForComputedStyle(page, '[data-testid="client-label"]', 'color', 'rgb(255, 0, 0)')

        await write(
          fixture.rootDir,
          'app/client-message.ts',
          getClientMessageSource('Client: browser update'),
        )
        await waitForText(page, '[data-testid="client-label"]', 'Client: browser update')
        assert.equal(server.readyCount, 1)

        let styleRequest = waitForStylesheetResponse(page, 200)
        await write(
          fixture.rootDir,
          'app/styles.css',
          '[data-testid="client-label"] { color: blue; }\n',
        )
        await styleRequest
        await waitForComputedStyle(page, '[data-testid="client-label"]', 'color', 'rgb(0, 0, 255)')
        assert.equal(server.readyCount, 1)

        let serverFrameReloaded = waitForConsoleMessage(page, 'Server frame reload complete')
        await write(fixture.rootDir, 'server-side-effect.ts', `export const sideEffect = 'mixed'\n`)
        await serverFrameReloaded
        await server.waitForReady(1)
        assert.equal(server.readyCount, 2)
      } finally {
        await server?.close()
        await fixture.close()
      }
    },
  )

  it(
    'reloads server-rendered content after a node-hmr server update',
    { skip: isBun && 'node-hmr requires Node.js loader hooks' },
    async (t) => {
      let fixture = await createNodeHmrFixture()
      let server: NodeHmrTestServer | undefined

      try {
        server = await startNodeHmrFixtureServer(fixture)
        let page = await serveNodeHmrFixture(t, server)
        let ready = await server.waitForReady(0)
        await navigateToHmrPage(page)
        await waitForText(page, '[data-testid="server-message"]', 'Server: before')
        await page.locator('[data-testid="client-field"]').fill('typed before reload')

        let serverReload = waitForConsoleMessage(page, 'Server frame reload complete')
        await write(
          fixture.rootDir,
          'server-message.ts',
          `export const serverMessage = 'Server: after restart'\n`,
        )

        let restarted = await server.waitForReady(1)
        assert.equal(restarted.pid, ready.pid)
        await serverReload
        await waitForText(page, '[data-testid="server-message"]', 'Server: after restart')
        assert.equal(
          await page.locator('[data-testid="client-field"]').inputValue(),
          'typed before reload',
        )
        assert.equal(server.readyCount, 2)
      } finally {
        await server?.close()
        await fixture.close()
      }
    },
  )

  it(
    'recovers page reload requests after a failed node-hmr restart is fixed',
    { skip: isBun && 'node-hmr requires Node.js loader hooks' },
    async (t) => {
      let fixture = await createNodeHmrFixture({ devProxy: true })
      let server: NodeHmrTestServer | undefined

      try {
        server = await startNodeHmrFixtureServer(fixture)
        let page = await serveNodeHmrFixture(t, server)
        let requestFailures = monitorLocalRequestFailures(page, server.baseUrl)
        await navigateToHmrPage(page)
        await waitForText(page, '[data-testid="server-message"]', 'Server: before')

        let restartFailed = server.waitForOutput(
          /Failed running server\.tsx\. Waiting for file changes/,
        )
        await write(fixture.rootDir, 'server-message.ts', `export const serverMessage = \n`)
        await restartFailed

        let reloadWhileBroken = page.goto('/')

        await write(
          fixture.rootDir,
          'server-message.ts',
          `export const serverMessage = 'Server: after fix'\n`,
        )

        await ignoreAbortedNavigation(reloadWhileBroken)
        await waitForText(page, '[data-testid="server-message"]', 'Server: after fix')
        await requestFailures.assertNone(server.output)
        assert.ok(server.readyCount > 1)
      } finally {
        await server?.close()
        await fixture.close()
      }
    },
  )

  it(
    'keeps page reload requests successful during rapid node-hmr restarts',
    { skip: isBun && 'node-hmr requires Node.js loader hooks' },
    async (t) => {
      let gates = await createFixtureGateServer()
      t.after(gates.close)
      let fixture = await createNodeHmrFixture({ devProxy: true, gateUrl: gates.url })
      let server: NodeHmrTestServer | undefined

      try {
        server = await startNodeHmrFixtureServer(fixture)
        let page = await serveNodeHmrFixture(t, server)
        let requestFailures = monitorLocalRequestFailures(page, server.baseUrl)
        await navigateToHmrPage(page)
        await waitForText(page, '[data-testid="server-message"]', 'Server: before')

        // Hold a reload in the first server, then restart it and keep writing while its disposal is
        // held. The restart drops the held request, so the proxy must retry it against the server
        // that loads the last write.
        let serverMessagePath = path.join(fixture.rootDir, 'server-message.ts')
        let heldReload = gates.hold('navigate')
        let reload = ignoreAbortedNavigation(page.goto('/'))
        void reload.catch(() => {})
        await heldReload.arrived
        let disposal = gates.hold('dispose')
        await writeServerMessage(server, serverMessagePath, 'Server: restart 1')
        await disposal.arrived
        await writeServerMessage(server, serverMessagePath, 'Server: restart 2')
        await writeServerMessage(server, serverMessagePath, 'Server: after rapid restarts')
        heldReload.release()
        disposal.release()
        await reload

        await waitForText(page, '[data-testid="server-message"]', 'Server: after rapid restarts')
        await requestFailures.assertNone(server.output)
        assert.ok(server.readyCount > 1)
      } finally {
        await server?.close()
        await fixture.close()
      }
    },
  )

  it('shows a top-layer error overlay for browser compile, CSS, and runtime HMR errors and clears on recovery', async (t) => {
    let fixture = await createHmrFixture()
    t.after(fixture.close)
    let page = await t.serve(await createHmrTestServer(fixture, { errorOverlay: true }))
    await navigateToHmrPage(page)

    await page.click('[data-testid="increment"]')
    await waitForText(page, '[data-testid="count"]', 'Count: 3')

    // Open an app modal <dialog> in the browser top layer to verify the overlay renders above it.
    await page.evaluate(() => {
      let dialog = document.createElement('dialog')
      dialog.id = 'app-top-layer-dialog'
      dialog.textContent = 'App modal'
      document.body.appendChild(dialog)
      dialog.showModal()
    })

    // 1. Client syntax error shows code frame above the app's modal dialog and clears on fix.
    await write(fixture.rootDir, 'app/counter.ts', 'export function broken( {\n')
    await page.waitForSelector('remix-hmr-error-overlay[data-remix-hmr-overlay="browser"]')
    let hitTag = await page.evaluate(() => {
      let el = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 3)
      return el?.tagName.toLowerCase()
    })
    assert.equal(hitTag, 'remix-hmr-error-overlay')

    let overlayInfo = await page.evaluate(() => {
      let root = document.querySelector('remix-hmr-error-overlay')?.shadowRoot
      return {
        summary: root?.querySelector('.details-summary')?.textContent ?? '',
        location: root?.querySelector('.details-location')?.textContent ?? '',
        hasCodeFrame: Boolean(root?.querySelector('.code-frame')),
      }
    })
    assert.match(overlayInfo.summary, /SyntaxError/)
    assert.match(overlayInfo.location, /counter\.ts:/)
    assert.equal(overlayInfo.hasCodeFrame, true)

    // Pressing Escape dismisses the overlay without closing the underlying app modal or losing state.
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('remix-hmr-error-overlay'))
    let appDialogStillOpen = await page.evaluate(
      () => (document.getElementById('app-top-layer-dialog') as HTMLDialogElement | null)?.open,
    )
    assert.equal(appDialogStillOpen, true)
    await page.evaluate(() => {
      let dialog = document.getElementById('app-top-layer-dialog') as HTMLDialogElement | null
      dialog?.close()
      dialog?.remove()
    })
    await waitForText(page, '[data-testid="count"]', 'Count: 3')

    // 2. Runtime throw during accepted HMR update keeps accept boundary and clears on fix.
    await write(
      fixture.rootDir,
      'app/counter.ts',
      `${getCounterModuleSource({ buttonText: 'Broken runtime' })}\nthrow new Error('Client runtime boom')\n`,
    )
    await page.waitForSelector('remix-hmr-error-overlay[data-remix-hmr-overlay="browser"]')
    let runtimeSummary = await page.evaluate(
      () =>
        document
          .querySelector('remix-hmr-error-overlay')
          ?.shadowRoot?.querySelector('.details-summary')?.textContent ?? '',
    )
    assert.equal(runtimeSummary, 'Error: Client runtime boom')

    await write(
      fixture.rootDir,
      'app/counter.ts',
      getCounterModuleSource({ buttonText: 'Recovered runtime' }),
    )
    await page.waitForFunction(() => !document.querySelector('remix-hmr-error-overlay'))
    await waitForText(page, '[data-testid="increment"]', 'Recovered runtime')
    await waitForText(page, '[data-testid="count"]', 'Count: 3')

    // 3. CSS @import error shows overlay with code frame and clears on fix.
    await write(fixture.rootDir, 'app/styles.css', '@import "./missing.css";\n')
    await page.waitForSelector('remix-hmr-error-overlay[data-remix-hmr-overlay="browser"]')
    let cssSummary = await page.evaluate(
      () =>
        document
          .querySelector('remix-hmr-error-overlay')
          ?.shadowRoot?.querySelector('.details-summary')?.textContent ?? '',
    )
    assert.match(cssSummary, /missing\.css/)

    await write(fixture.rootDir, 'app/styles.css', '@import "./theme.css";\n')
    await page.waitForFunction(() => !document.querySelector('remix-hmr-error-overlay'))
    await waitForText(page, '[data-testid="count"]', 'Count: 3')
  })

  it(
    'shows a live error overlay when node-hmr crashes and clears it on recovery',
    { skip: isBun && 'node-hmr requires Node.js loader hooks' },
    async (t) => {
      let fixture = await createNodeHmrFixture({ devProxy: true, errorOverlay: true })
      let server: NodeHmrTestServer | undefined

      try {
        server = await startNodeHmrFixtureServer(fixture)
        let page = await serveNodeHmrFixture(t, server)
        await navigateToHmrPage(page)
        await waitForText(page, '[data-testid="server-message"]', 'Server: before')

        await write(fixture.rootDir, 'server-message.ts', 'export const serverMessage = (\n')
        await page.waitForSelector('remix-hmr-error-overlay[data-remix-hmr-overlay="server"]')
        let serverOverlay = await page.evaluate(() => {
          let root = document.querySelector('remix-hmr-error-overlay')?.shadowRoot
          return {
            summary: root?.querySelector('.details-summary')?.textContent ?? '',
            location: root?.querySelector('.details-location')?.textContent ?? '',
            hasCodeFrame: Boolean(root?.querySelector('.code-frame')),
          }
        })
        assert.match(serverOverlay.summary, /SyntaxError/)
        assert.match(serverOverlay.location, /server-message\.ts:/)
        assert.equal(serverOverlay.hasCodeFrame, true)

        await write(
          fixture.rootDir,
          'server-message.ts',
          `export const serverMessage = 'Server: recovered'\n`,
        )
        await page.waitForFunction(() => !document.querySelector('remix-hmr-error-overlay'))
        await waitForText(page, '[data-testid="server-message"]', 'Server: recovered')
      } finally {
        await server?.close()
        await fixture.close()
      }
    },
  )

  it('tracks browser and server error overlays independently across concurrent updates', async (t) => {
    let fixture = await createHmrFixture()
    t.after(fixture.close)
    await write(
      fixture.rootDir,
      'app/counter.ts',
      `${getCounterModuleSource({ buttonText: 'Increment' })}\nif (import.meta.hot) { import.meta.hot.on('server:update', () => console.log('test:server-update-handled')) }\n`,
    )
    let server = await createHmrTestServer(fixture, { errorOverlay: true })
    let page = await t.serve(server)
    await navigateToHmrPage(page)

    let readOverlay = () =>
      page.evaluate(() => {
        let host = document.querySelector('remix-hmr-error-overlay')
        return host
          ? {
              source: host.getAttribute('data-remix-hmr-overlay'),
              summary: host.shadowRoot?.querySelector('.details-summary')?.textContent ?? '',
            }
          : null
      })

    // 1. An unrelated server:update or valid JS edit must not dismiss an active CSS error overlay.
    await write(fixture.rootDir, 'app/styles.css', '@import "./missing.css";\n')
    await page.waitForSelector('remix-hmr-error-overlay[data-remix-hmr-overlay="browser"]')

    let serverUpdateHandled = waitForConsoleMessage(page, 'test:server-update-handled')
    server.sendHmrEvent({ type: 'server:update' })
    await serverUpdateHandled
    let overlay = await readOverlay()
    assert.equal(overlay?.source, 'browser')
    assert.match(overlay?.summary ?? '', /missing\.css/)

    let counterAccepted = waitForConsoleMessage(
      page,
      '[remix] HMR accepted update /assets/app/counter.ts',
    )
    await write(
      fixture.rootDir,
      'app/counter.ts',
      `${getCounterModuleSource({ buttonText: 'Still broken CSS' })}\nif (import.meta.hot) { import.meta.hot.on('server:update', () => console.log('test:server-update-handled')) }\n`,
    )
    await counterAccepted
    await waitForText(page, '[data-testid="increment"]', 'Still broken CSS')
    overlay = await readOverlay()
    assert.equal(overlay?.source, 'browser')
    assert.match(overlay?.summary ?? '', /missing\.css/)

    // 2. Clearing a server:error while a browser:error is still active restores the browser overlay.
    server.sendHmrEvent({
      type: 'server:error',
      exitCode: 1,
      signal: null,
      error: {
        name: 'SyntaxError',
        message: 'Server boom',
        loc: { file: 'server.ts', line: 1, column: 1 },
      },
    })
    await page.waitForSelector('remix-hmr-error-overlay[data-remix-hmr-overlay="server"]')
    overlay = await readOverlay()
    assert.equal(overlay?.summary, 'SyntaxError: Server boom')

    serverUpdateHandled = waitForConsoleMessage(page, 'test:server-update-handled')
    server.sendHmrEvent({ type: 'server:update' })
    await serverUpdateHandled
    await page.waitForSelector('remix-hmr-error-overlay[data-remix-hmr-overlay="browser"]')
    overlay = await readOverlay()
    assert.match(overlay?.summary ?? '', /missing\.css/)

    // 3. Fixing the browser error while a server:error is active keeps the server overlay visible
    //    until server:update clears the server error too.
    server.sendHmrEvent({
      type: 'server:error',
      exitCode: 1,
      signal: null,
      error: {
        name: 'SyntaxError',
        message: 'Server boom again',
      },
    })
    await page.waitForSelector('remix-hmr-error-overlay[data-remix-hmr-overlay="server"]')

    let fixedStyleResponse = waitForStylesheetResponse(page, 200)
    await write(fixture.rootDir, 'app/styles.css', '@import "./theme.css";\n')
    await fixedStyleResponse
    overlay = await readOverlay()
    assert.equal(overlay?.source, 'server')
    assert.equal(overlay?.summary, 'SyntaxError: Server boom again')

    serverUpdateHandled = waitForConsoleMessage(page, 'test:server-update-handled')
    server.sendHmrEvent({ type: 'server:update' })
    await serverUpdateHandled
    await page.waitForFunction(() => !document.querySelector('remix-hmr-error-overlay'))

    // 4. Reconnecting the HMR event stream clears a stale server:error overlay.
    server.sendHmrEvent({
      type: 'server:error',
      exitCode: 1,
      signal: null,
      error: { name: 'Error', message: 'EADDRINUSE' },
    })
    await page.waitForSelector('remix-hmr-error-overlay[data-remix-hmr-overlay="server"]')

    let lostConnection = waitForConsoleMessage(page, '[remix] HMR connection lost')
    let reconnected = waitForConsoleMessage(page, '[remix] HMR connected')
    await server.stopAssets()
    await lostConnection
    await server.startAssets()
    await reconnected
    await page.waitForFunction(() => !document.querySelector('remix-hmr-error-overlay'))
  })
})

async function writeServerMessage(
  server: NodeHmrTestServer,
  filePath: string,
  message: string,
): Promise<void> {
  let observed = server.waitForOutput(/(hmr update|restart) server-message\.ts/)
  await writeFileAtomically(filePath, `export const serverMessage = '${message}'\n`)
  await observed
}

// The browser runtime applies updates in order, so this proves earlier updates were handled.
async function applyLaterBrowserUpdate(page: TestPage, fixture: HmrFixture): Promise<void> {
  let accepted = waitForConsoleMessage(page, '[remix] HMR accepted update /assets/app/counter.ts')
  await write(
    fixture.rootDir,
    'app/counter.ts',
    getCounterModuleSource({ buttonText: 'Increment after later update' }),
  )
  await accepted
  await waitForText(page, '[data-testid="increment"]', 'Increment after later update')
}

async function assertHmrImportMapNonce(
  t: TestContext,
  source: 'import-map' | 'meta',
): Promise<void> {
  let fixture = await createHmrFixture({ counterBareImportConfigured: true })
  t.after(fixture.close)
  let page = await t.serve(await createHmrTestServer(fixture))
  let nonce = 'hmr-document-nonce'
  await page.route('**/', async (route) => {
    let response = await route.fetch()
    let html = (await response.text())
      .replace(
        '<script type="importmap">',
        `<meta name="rmx-nonce" nonce="${source === 'meta' ? nonce : 'other-nonce'}">` +
          `<script ${source === 'import-map' ? 'data-rmx-import-map ' : ''}nonce="${nonce}" type="importmap">`,
      )
      .replace('<script type="module"', `<script nonce="${nonce}" type="module"`)
    await route.fulfill({
      response,
      body: html,
      headers: {
        ...response.headers(),
        'Content-Security-Policy': `script-src 'self' 'nonce-${nonce}' blob:`,
      },
    })
  })
  await page.addInitScript(() => {
    let violations: string[] = []
    Reflect.set(window, 'cspViolations', violations)
    document.addEventListener('securitypolicyviolation', (event) => {
      violations.push(`${event.effectiveDirective}: ${event.blockedURI}`)
    })
  })
  await navigateToHmrPage(page)
  await waitForText(page, '[data-testid="increment"]', 'Increment')
  await page.locator('[data-testid="field"]').fill('keep me')
  await page.evaluate(() => {
    for (let element of document.querySelectorAll<HTMLElement>(
      'meta[name="rmx-nonce"],script[type="importmap"]',
    )) {
      element.nonce = 'later-response-nonce'
    }
  })

  await write(
    fixture.rootDir,
    'app/counter.ts',
    getCounterModuleSource({ bareImport: true, buttonText: 'Increment with CSP' }),
  )

  await waitForText(page, '[data-testid="increment"]', 'Package: Increment with CSP')
  assert.equal(await page.locator('[data-testid="field"]').inputValue(), 'keep me')
  assert.equal(await page.locator('script[type="importmap"]').count(), 2)
  assert.equal(
    await page.evaluate(
      () =>
        Array.from(document.querySelectorAll<HTMLScriptElement>('script[type="importmap"]')).at(-1)
          ?.nonce,
    ),
    nonce,
  )
  assert.deepEqual(await page.evaluate(() => Reflect.get(window, 'cspViolations')), [])
}

type HmrFixture = {
  close(): Promise<void>
  renderDocument?: (assetServer: AssetServer) => Promise<ReadableStream<Uint8Array>>
  rootDir: string
}

type NodeHmrFixture = {
  close(): Promise<void>
  devProxy: boolean
  rootDir: string
}

type HmrTestServer = {
  baseUrl: string
  close(): Promise<void>
  getScriptEntry(filePath: string): ReturnType<AssetServer['getScriptEntry']>
  restartAssets(): Promise<void>
  sendHmrEvent(payload: HmrPayload): void
  startAssets(): Promise<void>
  stopAssets(): Promise<void>
  waitForBrowserUpdate(pathname: string): Promise<void>
}

type BrowserHmrFileEvent = {
  event: 'add' | 'change' | 'unlink'
  filePath: string
}

type BrowserHmrEvent =
  | {
      data: Record<string, unknown>
      files?: string[]
      type: 'update'
    }
  | {
      files?: string[]
      type: 'reload'
    }

type BrowserHmrFileEventHandler = (
  events: readonly BrowserHmrFileEvent[],
) => Promise<readonly BrowserHmrEvent[]>

type NodeHmrTestServer = {
  baseUrl: string
  close(): Promise<void>
  output: string
  readyCount: number
  waitForOutput(pattern: RegExp): Promise<void>
  waitForReady(index: number): Promise<{ pid: number; port: number }>
}

type TestPage = Awaited<ReturnType<TestContext['serve']>>

type PageRequest = {
  method(): string
  url(): string
}

type PageDiagnostics = {
  consoleMessages: string[]
  getServerOutput?: () => string
  navigations: string[]
  pageErrors: string[]
  pendingRequests: Map<PageRequest, number>
  requestFailures: string[]
  responseFailures: string[]
}

const pageDiagnostics = new WeakMap<TestPage, PageDiagnostics>()

async function serveNodeHmrFixture(t: TestContext, server: NodeHmrTestServer): Promise<TestPage> {
  let page = await t.serve(server)
  attachPageDiagnostics(page, () => server.output)
  return page
}

function attachPageDiagnostics(page: TestPage, getServerOutput?: () => string): PageDiagnostics {
  let diagnostics = pageDiagnostics.get(page)
  if (diagnostics !== undefined) {
    diagnostics.getServerOutput = getServerOutput ?? diagnostics.getServerOutput
    return diagnostics
  }

  diagnostics = {
    consoleMessages: [],
    getServerOutput,
    navigations: [],
    pageErrors: [],
    pendingRequests: new Map(),
    requestFailures: [],
    responseFailures: [],
  }
  pageDiagnostics.set(page, diagnostics)

  page.on('console', (message) => {
    diagnostics.consoleMessages.push(`${message.type()}: ${message.text()}`)
  })
  page.on('pageerror', (error) => {
    diagnostics.pageErrors.push(error.stack ?? error.message)
  })
  page.on('framenavigated', (frame) => {
    if (frame.parentFrame() !== null) return
    diagnostics.navigations.push(frame.url())
  })
  page.on('request', (request) => {
    diagnostics.pendingRequests.set(request, Date.now())
  })
  page.on('requestfailed', (request) => {
    diagnostics.pendingRequests.delete(request)
    let failureText = request.failure()?.errorText
    diagnostics.requestFailures.push(
      `${request.method()} ${request.url()}${failureText ? ` (${failureText})` : ''}`,
    )
  })
  page.on('requestfinished', (request) => {
    diagnostics.pendingRequests.delete(request)
  })
  page.on('response', (response) => {
    if (response.status() < 400) return
    diagnostics.responseFailures.push(`${response.status()} ${response.url()}`)
  })

  return diagnostics
}

function formatPageDiagnostics(page: TestPage): string {
  let diagnostics = attachPageDiagnostics(page)
  let now = Date.now()
  let pendingRequests = Array.from(
    diagnostics.pendingRequests,
    ([request, startedAt]) => `${request.method()} ${request.url()} (${now - startedAt}ms)`,
  )
  let browserName = page.context().browser()?.browserType().name() ?? 'unknown'
  let sections = [
    `browser:\n${browserName}`,
    formatDiagnosticsSection('console', diagnostics.consoleMessages),
    formatDiagnosticsSection('pageerror', diagnostics.pageErrors),
    formatDiagnosticsSection('navigation', diagnostics.navigations),
    formatDiagnosticsSection('pending request', pendingRequests),
    formatDiagnosticsSection('requestfailed', diagnostics.requestFailures),
    formatDiagnosticsSection('response >= 400', diagnostics.responseFailures),
  ].filter(Boolean)

  let serverOutput = diagnostics.getServerOutput?.()
  if (serverOutput) {
    sections.push(`server output:\n${serverOutput}`)
  }

  return sections.join('\n\n')
}

function formatDiagnosticsSection(label: string, values: string[]): string {
  if (values.length === 0) return ''
  return `${label}:\n${values.slice(-30).join('\n')}`
}

async function createHmrFixture(
  options: {
    browserInvalidationFixture?: {
      message: string
      messageAccepts?: boolean
      parentAccepts: boolean
      trackDependencyDispose?: boolean
    }
    conflictingInitialBareImport?: boolean
    counterBareImport?: boolean
    counterBareImportConfigured?: boolean
    counterBarrelHmrBoundary?: boolean
    counterPackageImport?: boolean
    counterExtraExports?: string
    preloadScripts?: boolean
  } = {},
): Promise<HmrFixture> {
  let tmpDir = path.join(packageDir, '.tmp')
  await fs.mkdir(tmpDir, { recursive: true })
  let rootDir = await fs.mkdtemp(path.join(tmpDir, 'hmr-e2e-'))
  let polyfillEntryPath = path
    .relative(
      path.join(rootDir, 'app'),
      path.join(workspaceDir, 'packages/multiple-import-maps-polyfill/src/index.ts'),
    )
    .replaceAll(path.sep, '/')
  if (!polyfillEntryPath.startsWith('.')) polyfillEntryPath = `./${polyfillEntryPath}`

  await write(
    rootDir,
    'tsconfig.json',
    JSON.stringify(
      (options.counterBareImport || options.counterBareImportConfigured) &&
        !options.counterPackageImport
        ? getHmrTsconfig('./app/test-package.ts')
        : getHmrTsconfig(),
    ),
  )
  if (options.counterBarrelHmrBoundary) {
    await write(rootDir, 'app/package.json', JSON.stringify({ sideEffects: false }))
    await write(rootDir, 'app/counter-inner.ts', "export { renderCounter } from './counter.ts'\n")
    await write(
      rootDir,
      'app/counter-barrel.ts',
      "export { renderCounter } from './counter-inner.ts'\n",
    )
    await write(
      rootDir,
      'app/counter-consumer.ts',
      [
        "import { renderCounter } from './counter-barrel.ts'",
        '',
        'export function startCounter() {',
        '  renderCounter()',
        '}',
        '',
        'if (import.meta.hot) {',
        '  import.meta.hot.accept((module) => module?.startCounter())',
        '}',
        '',
      ].join('\n'),
    )
  }
  await write(
    rootDir,
    'index.html',
    [
      '<!doctype html>',
      '<html>',
      '  <head>',
      '    <title>HMR Test</title>',
      '    <link rel="stylesheet" href="/assets/app/styles.css">',
      '  </head>',
      '  <body>',
      '    <div id="app"></div>',
      '    <script type="module" src="/assets/app/entry.tsx"></script>',
      '  </body>',
      '</html>',
      '',
    ].join('\n'),
  )
  if (options.browserInvalidationFixture) {
    await writeBrowserInvalidationFixture(
      rootDir,
      options.browserInvalidationFixture,
      polyfillEntryPath,
    )
  } else {
    let counterModule = options.counterBarrelHmrBoundary ? './counter-consumer.ts' : './counter.ts'
    let counterImport = options.counterBarrelHmrBoundary
      ? "import { startCounter } from './counter-consumer.ts'"
      : "import { renderCounter } from './counter.ts'"
    let startCounter = options.counterBarrelHmrBoundary ? 'startCounter()' : 'renderCounter()'
    await write(
      rootDir,
      'app/entry.tsx',
      [
        `import { importModule } from ${JSON.stringify(polyfillEntryPath)}`,
        counterImport,
        '',
        `await importModule(${JSON.stringify(counterModule)}, import.meta.url)`,
        '',
        "let app = document.getElementById('app')",
        "if (!app) throw new Error('Missing app container')",
        '',
        'app.innerHTML = \'<main><input data-testid="field"><p data-testid="count"></p><button data-testid="increment"></button></main>\'',
        startCounter,
        "document.documentElement.dataset.hmrReady = 'true'",
        '',
      ].join('\n'),
    )
  }
  await write(
    rootDir,
    'app/counter.ts',
    getCounterModuleSource({
      bareImport: options.counterBareImport || options.counterPackageImport,
      buttonText: 'Increment',
      extraExports: options.counterExtraExports,
    }),
  )
  if (options.counterPackageImport) {
    await write(
      rootDir,
      'app/node_modules/test-package/package.json',
      JSON.stringify(getHmrPackageJson('./current.ts')),
    )
    await write(
      rootDir,
      'app/node_modules/test-package/current.ts',
      `export const buttonPrefix = 'Package: '\n`,
    )
    await write(
      rootDir,
      'app/node_modules/test-package/next.ts',
      `export const buttonPrefix = 'Updated package: '\n`,
    )
  } else if (options.counterBareImport || options.counterBareImportConfigured) {
    await write(rootDir, 'app/test-package.ts', `export const buttonPrefix = 'Package: '\n`)
    await write(
      rootDir,
      'app/test-package-next.ts',
      `export const buttonPrefix = 'Updated package: '\n`,
    )
    await write(
      rootDir,
      'app/feature.ts',
      [
        "import { buttonPrefix as packagePrefix } from 'test-package'",
        '',
        "export const buttonPrefix = packagePrefix.replace('Package', 'Feature')",
        '',
      ].join('\n'),
    )
  }
  await write(rootDir, 'app/styles.css', '@import "./theme.css";\n')
  await write(
    rootDir,
    'app/theme.css',
    '[data-testid="increment"] { color: red; padding: 13px; }\n',
  )

  let documentRenderCount = 0

  return {
    rootDir,
    async renderDocument(assetServer) {
      documentRenderCount++
      let { href, importMap, preloads } = await assetServer.getScriptEntry(
        path.join(rootDir, 'app/entry.tsx'),
      )
      if (options.conflictingInitialBareImport && documentRenderCount === 1) {
        importMap.scopes ??= {}
        importMap.scopes['/assets/app/'] = {
          ...importMap.scopes['/assets/app/'],
          'test-package': '/assets/app/test-package-next.ts',
        }
      }
      let html = [
        '<!doctype html>',
        '<html>',
        '  <head>',
        '    <title>HMR Test</title>',
        '    <link rel="stylesheet" href="/assets/app/styles.css">',
        `    <script type="importmap">${JSON.stringify(importMap)}</script>`,
        ...(options.preloadScripts
          ? preloads.map((preload) => `    <link rel="modulepreload" href="${preload}">`)
          : []),
        '  </head>',
        '  <body>',
        '    <div id="app"></div>',
        `    <script type="module" src="${href}"></script>`,
        '  </body>',
        '</html>',
        '',
      ].join('\n')
      let body = new Response(html).body
      assert.ok(body)
      return body
    },
    async close() {
      await removeFixtureDir(rootDir)
    },
  }
}

function getHmrPackageJson(target: string): object {
  return {
    exports: target,
    name: 'test-package',
    type: 'module',
  }
}

function getHmrTsconfig(bareImportTarget?: string): object {
  return {
    compilerOptions: {
      jsx: 'react-jsx',
      ...(bareImportTarget
        ? {
            baseUrl: '.',
            paths: {
              'test-package': [bareImportTarget],
            },
          }
        : {}),
    },
  }
}

function getCounterModuleSource(options: {
  bareImport?: boolean
  buttonPrefixImport?: string
  buttonText: string
  extraExports?: string
}): string {
  let buttonPrefixImport = options.bareImport ? 'test-package' : options.buttonPrefixImport
  let runtimeExportNames = ['renderCounter']
  if (options.extraExports?.includes('foo')) runtimeExportNames.push('foo')
  if (options.extraExports?.includes('loader')) runtimeExportNames.push('loader')

  return [
    ...(buttonPrefixImport
      ? [`import { buttonPrefix } from ${JSON.stringify(buttonPrefixImport)}`, '']
      : []),
    `let buttonText = ${JSON.stringify(options.buttonText)}`,
    ...(buttonPrefixImport ? ['let currentButtonPrefix = buttonPrefix'] : []),
    'let count = 3',
    '',
    'export function renderCounter() {',
    '  document.querySelector(\'[data-testid="count"]\')!.textContent = `Count: ${count}`',
    `  document.querySelector('[data-testid="increment"]')!.textContent = ${
      buttonPrefixImport ? 'currentButtonPrefix + buttonText' : 'buttonText'
    }`,
    '}',
    '',
    options.extraExports ?? '',
    '',
    'if (import.meta.hot) {',
    ...(options.bareImport
      ? [
          "  import.meta.hot.accept('test-package', (module) => {",
          "    if (module && typeof module === 'object' && 'buttonPrefix' in module) {",
          '      currentButtonPrefix = String(module.buttonPrefix)',
          '      renderCounter()',
          '    }',
          '  })',
        ]
      : []),
    '  let runtimeExports = {',
    '    ...(import.meta.hot.data.runtimeExports as Record<string, unknown> | undefined),',
    ...runtimeExportNames.map((name) => `    ${name},`),
    '  }',
    '  import.meta.hot.data.runtimeExports = runtimeExports',
    '',
    '  import.meta.hot.accept((module) => {',
    '    if (!module || typeof module !== "object") return',
    '',
    '    for (let name of Object.keys(module)) {',
    '      if (!Object.prototype.hasOwnProperty.call(runtimeExports, name)) {',
    '        import.meta.hot.invalidate(`Updated browser module added export "${name}"`)',
    '        return',
    '      }',
    '    }',
    '',
    '    for (let name of Object.keys(runtimeExports)) {',
    '      if (!Object.prototype.hasOwnProperty.call(module, name)) {',
    '        import.meta.hot.invalidate(`Updated browser module removed export "${name}"`)',
    '        return',
    '      }',
    '      if (name !== "renderCounter" && runtimeExports[name] !== module[name]) {',
    '        import.meta.hot.invalidate(`Updated browser module changed export "${name}"`)',
    '        return',
    '      }',
    '    }',
    '',
    '    module.renderCounter()',
    '  })',
    '}',
    '',
  ].join('\n')
}

function getInactiveModuleSource(value: string): string {
  return [
    `export const value = ${JSON.stringify(value)}`,
    '',
    'if (import.meta.hot) import.meta.hot.accept()',
    '',
  ].join('\n')
}

async function writeBrowserInvalidationFixture(
  rootDir: string,
  options: {
    message: string
    messageAccepts?: boolean
    parentAccepts: boolean
    trackDependencyDispose?: boolean
  },
  polyfillEntryPath: string,
): Promise<void> {
  await write(
    rootDir,
    'app/entry.tsx',
    [
      `import { importModule } from ${JSON.stringify(polyfillEntryPath)}`,
      "import { renderMessage } from './browser-parent.ts'",
      '',
      "await importModule('./browser-parent.ts', import.meta.url)",
      '',
      "let app = document.getElementById('app')",
      "if (!app) throw new Error('Missing app container')",
      '',
      'app.innerHTML = \'<main><input data-testid="field"><p data-testid="browser-message"></p></main>\'',
      'renderMessage()',
      "document.documentElement.dataset.hmrReady = 'true'",
      '',
    ].join('\n'),
  )
  await write(
    rootDir,
    'app/browser-parent.ts',
    [
      "import { message } from './browser-message.ts'",
      '',
      'let currentMessage = message',
      '',
      'export function renderMessage() {',
      '  let el = document.querySelector(\'[data-testid="browser-message"]\')',
      '  if (el) el.textContent = currentMessage',
      '}',
      '',
      ...(options.parentAccepts
        ? [
            'if (import.meta.hot) {',
            "  import.meta.hot.accept('./browser-message.ts', (module) => {",
            "    if (module && typeof module === 'object' && 'message' in module) {",
            '      currentMessage = String(module.message)',
            ...(options.trackDependencyDispose
              ? [
                  '      ;(window as unknown as { __remixHmrEvents?: string[] }).__remixHmrEvents?.push(`parent accept: ${currentMessage}`)',
                ]
              : []),
            '      renderMessage()',
            '    }',
            '  })',
            '}',
            '',
          ]
        : []),
    ].join('\n'),
  )
  await write(
    rootDir,
    'app/browser-message.ts',
    getBrowserInvalidationMessageSource(options.message, {
      messageAccepts: options.messageAccepts,
      trackDependencyDispose: options.trackDependencyDispose,
    }),
  )
}

async function writeBrowserInvalidationMessage(
  rootDir: string,
  message: string,
  options: { messageAccepts?: boolean; trackDependencyDispose?: boolean } = {},
): Promise<void> {
  await write(
    rootDir,
    'app/browser-message.ts',
    getBrowserInvalidationMessageSource(message, options),
  )
}

function getBrowserInvalidationMessageSource(
  message: string,
  options: { messageAccepts?: boolean; trackDependencyDispose?: boolean } = {},
): string {
  return [
    ...(options.trackDependencyDispose
      ? [
          'let hmrEvents = ((window as unknown as { __remixHmrEvents?: string[] }).__remixHmrEvents ??= [])',
          'if (import.meta.hot?.data.disposedMessage) {',
          '  hmrEvents.push(`message eval after dispose: ${import.meta.hot.data.disposedMessage}`)',
          '}',
          `hmrEvents.push(${JSON.stringify(`message eval: ${message}`)})`,
          '',
        ]
      : []),
    `export const message = ${JSON.stringify(message)}`,
    '',
    'if (import.meta.hot) {',
    ...(options.trackDependencyDispose
      ? [
          '  import.meta.hot.dispose((data) => {',
          '    hmrEvents.push(`message dispose: ${message}`)',
          '    data.disposedMessage = message',
          '  })',
        ]
      : []),
    ...(options.messageAccepts === false
      ? []
      : [
          '  import.meta.hot.accept(() => {',
          "    import.meta.hot.invalidate('browser message boundary declined update')",
          '  })',
        ]),
    '}',
    '',
  ].join('\n')
}

async function createNodeHmrFixture(
  options: {
    devProxy?: boolean
    errorOverlay?: boolean
    gateUrl?: string
  } = {},
): Promise<NodeHmrFixture> {
  let tmpDir = path.join(packageDir, '.tmp')
  await fs.mkdir(tmpDir, { recursive: true })
  let rootDir = await fs.mkdtemp(path.join(tmpDir, 'node-hmr-e2e-'))

  await writeWorkspacePackageLinks(rootDir, [
    '@remix-run/assets',
    '@remix-run/node-hmr',
    '@remix-run/node-tsx',
  ])
  await write(
    rootDir,
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: {
        jsx: 'react-jsx',
      },
    }),
  )
  await write(rootDir, 'server-message.ts', `export const serverMessage = 'Server: before'\n`)
  await write(rootDir, 'server-side-effect.ts', `export const sideEffect = 'initial'\n`)
  await write(rootDir, 'app/client-message.ts', getClientMessageSource('Client: before'))
  await write(rootDir, 'app/styles.css', '[data-testid="client-label"] { color: red; }\n')
  await write(
    rootDir,
    'app/entry.ts',
    [
      "import { clientMessage } from './client-message.ts'",
      '',
      'let clientLabel = document.querySelector(\'[data-testid="client-label"]\')',
      "if (!clientLabel) throw new Error('Missing client label')",
      '',
      'clientLabel.textContent = clientMessage',
      '',
      'if (import.meta.hot) {',
      '  import.meta.hot.accept() ',
      "  import.meta.hot.accept('./client-message.ts', (module) => {",
      "    if (module && typeof module === 'object' && 'clientMessage' in module) {",
      '      clientLabel.textContent = String(module.clientMessage)',
      '    }',
      '  })',
      '  import.meta.hot.on("server:update", async () => {',
      "    let response = await fetch('/', { headers: { Accept: 'text/html' } })",
      '    let html = await response.text()',
      '    let document = new DOMParser().parseFromString(html, "text/html")',
      '    let nextMessage = document.querySelector(\'[data-testid="server-message"]\')',
      '    let currentMessage = globalThis.document.querySelector(\'[data-testid="server-message"]\')',
      '    if (nextMessage && currentMessage) currentMessage.textContent = nextMessage.textContent',
      '    console.info("Server frame reload complete")',
      '  })',
      '}',
      "document.documentElement.dataset.hmrReady = 'true'",
      '',
    ].join('\n'),
  )
  await write(rootDir, 'server.tsx', getNodeHmrServerSource(rootDir, options))
  await write(
    rootDir,
    'dev.ts',
    options.devProxy
      ? getNodeHmrProxyDevSource()
      : [
          `import { run } from ${JSON.stringify(nodeHmrImportUrl)}`,
          ``,
          `run('server.tsx', {`,
          `  nodeArgs: ['--import', ${JSON.stringify(nodeTsxImportUrl)}],`,
          `})`,
        ].join('\n'),
  )

  return {
    devProxy: options.devProxy === true,
    rootDir,
    async close() {
      await removeFixtureDir(rootDir)
    },
  }
}

async function removeFixtureDir(fixturePath: string): Promise<void> {
  await fs.rm(fixturePath, {
    force: true,
    maxRetries: process.platform === 'win32' ? 5 : 0,
    recursive: true,
    retryDelay: 100,
  })
}

function getClientMessageSource(message: string): string {
  return [`export const clientMessage = ${JSON.stringify(message)}`, ''].join('\n')
}
function getNodeHmrProxyDevSource(): string {
  return [
    "import { createServer } from 'node:http'",
    "import { readFile } from 'node:fs/promises'",
    `import { createFetchProxy } from ${JSON.stringify(fetchProxyImportUrl)}`,
    `import { createHmrReadyFetch, run } from ${JSON.stringify(nodeHmrImportUrl)}`,
    `import { createRequestListener } from ${JSON.stringify(nodeFetchServerImportUrl)}`,
    '',
    'let originPort = Number(process.env.TEST_SERVER_PORT ?? 0)',
    '',
    "let app = run('server.tsx', {",
    '  env: process.env,',
    `  nodeArgs: ['--import', ${JSON.stringify(nodeTsxImportUrl)}],`,
    '})',
    '',
    'let proxyFetch = createFetchProxy("http://127.0.0.1:0", {',
    '  xForwardedHeaders: true,',
    '  async fetch(input, init) {',
    '    let url = new URL(String(input))',
    '    // The child writes this file before it reports ready, and createHmrReadyFetch only calls',
    '    // this after the runner is ready.',
    '    url.port = await readFile(process.env.CHILD_PORT_FILE, "utf8")',
    '    return await fetch(url, init)',
    '  },',
    '})',
    '',
    'let server = createServer(',
    '  createRequestListener(createHmrReadyFetch(app, proxyFetch), {',
    '    onError(error) {',
    "      console.error('[node-hmr-proxy:onError]', formatError(error))",
    "      return new Response('Internal Server Error', {",
    "        headers: { 'Content-Type': 'text/plain' },",
    '        status: 500,',
    '      })',
    '    },',
    '  }),',
    ')',
    '',
    'server.listen(originPort, "127.0.0.1", () => {',
    '  let address = server.address()',
    '  if (address && typeof address === "object") {',
    '    console.log(JSON.stringify({ type: "proxy-ready", port: address.port, pid: process.pid }))',
    '  }',
    '})',
    '',
    'process.once("SIGINT", closeProxy)',
    'process.once("SIGTERM", closeProxy)',
    '',
    'function closeProxy() {',
    '  server.closeAllConnections()',
    '  server.close()',
    '}',
    '',
    'function formatError(error) {',
    '  if (!(error instanceof Error)) return String(error)',
    '  return JSON.stringify({',
    '    cause: error.cause instanceof Error ? {',
    '      message: error.cause.message,',
    '      name: error.cause.name,',
    '      stack: error.cause.stack,',
    '    } : error.cause,',
    '    message: error.message,',
    '    name: error.name,',
    '    stack: error.stack,',
    '  })',
    '}',
    '',
  ].join('\n')
}

function getNodeHmrServerSource(
  rootDir: string,
  options: { errorOverlay?: boolean; gateUrl?: string; title?: string } = {},
): string {
  let appDir = path.relative(workspaceDir, path.join(rootDir, 'app'))

  return [
    "import { createServer } from 'node:http'",
    "import { readFile, writeFile } from 'node:fs/promises'",
    "import { createAssetServer } from '@remix-run/assets'",
    "import { createBrowserHmrChannel, emitServerReady } from '@remix-run/node-hmr/runtime'",
    "import { serverMessage } from './server-message.ts'",
    "import { sideEffect } from './server-side-effect.ts'",
    '',
    "let title = '" + (options.title ?? 'Initial') + "'",
    `let gateUrl = ${JSON.stringify(options.gateUrl ?? '')}`,
    'void sideEffect',
    'let assetServer = createAssetServer({',
    `  allowFiles: [${JSON.stringify(`${appDir}/**`)}],`,
    "  basePath: '/assets',",
    '  mounts: {',
    `    app: ${JSON.stringify(appDir)},`,
    '  },',
    options.errorOverlay
      ? '  hmr: { channel: createBrowserHmrChannel, errorOverlay: true },'
      : '  hmr: createBrowserHmrChannel,',
    '  onError(error) {',
    '    console.error(error)',
    '  },',
    `  rootDir: ${JSON.stringify(workspaceDir)},`,
    '  watch: {',
    '    poll: true,',
    '    pollInterval: 50,',
    '  },',
    '})',
    '',
    'function renderDocument() {',
    '  return [',
    "    '<!doctype html>',",
    "    '<html>',",
    "    '<head>',",
    '    `<title>${title}</title>`,',
    '    \'<link rel="stylesheet" href="/assets/app/styles.css">\',',
    "    '</head>',",
    "    '<body>',",
    "    '<main>',",
    '    \'<input data-testid="document-field">\',',
    '    `<p data-testid="server-message">${serverMessage}</p>`,',
    '    \'<input data-testid="client-field">\',',
    '    \'<span data-testid="client-label"></span>\',',
    "    '</main>',",
    '    \'<script src="/assets/app/entry.ts" type="module"></script>\',',
    "    '</body>',",
    "    '</html>',",
    "    '',",
    "  ].join('\\n')",
    '}',
    '',
    'let server = createServer(async (request, response) => {',
    '  try {',
    "    let host = request.headers.host ?? '127.0.0.1'",
    "    let url = new URL(request.url ?? '/', `http://${host}`)",
    '',
    "    if (url.pathname === '/') {",
    "      await gate('navigate')",
    '      // A restart can close this connection while the request waits at the gate.',
    '      if (response.socket?.destroyed !== false) return',
    '      await writeFetchResponse(',
    '        response,',
    '        new Response(renderDocument(), {',
    '          headers: {',
    "            'Cache-Control': 'no-cache',",
    "            'Content-Type': 'text/html; charset=utf-8',",
    '          },',
    '        }),',
    '      )',
    '      return',
    '    }',
    '',
    "    if (url.pathname.startsWith('/assets/')) {",
    '      let assetResponse = await assetServer.fetch(',
    '        new Request(url, {',
    '          headers: toFetchHeaders(request.headers),',
    '          method: request.method,',
    '        }),',
    '      )',
    '      if (assetResponse) {',
    '        await writeFetchResponse(response, assetResponse)',
    '        return',
    '      }',
    '    }',
    '',
    "    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })",
    "    response.end('Not Found')",
    '  } catch (error) {',
    "    response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })",
    '    response.end(error instanceof Error ? error.stack : String(error))',
    '  }',
    '})',
    '',
    'let serverPortFile = process.env.TEST_CHILD_SERVER_PORT ? undefined : process.env.TEST_SERVER_PORT_FILE',
    'let serverPort = await getServerPort()',
    'server.listen(serverPort, "127.0.0.1", async () => {',
    '  let address = server.address()',
    "  if (address && typeof address === 'object') {",
    '    if (process.env.CHILD_PORT_FILE) await writeFile(process.env.CHILD_PORT_FILE, String(address.port))',
    '    if (serverPortFile) await writeFile(serverPortFile, String(address.port))',
    '    emitServerReady()',
    "    console.log(JSON.stringify({ type: 'ready', port: address.port, pid: process.pid }))",
    '  }',
    '})',
    '',
    'async function getServerPort() {',
    '  if (serverPortFile) {',
    '    try {',
    "      let port = Number(await readFile(serverPortFile, 'utf8'))",
    '      if (port > 0) return port',
    '    } catch {}',
    '  }',
    '  return Number(process.env.TEST_CHILD_SERVER_PORT ?? process.env.TEST_SERVER_PORT ?? 0)',
    '}',
    '',
    'if (import.meta.hot) {',
    '  import.meta.hot.accept()',
    '  import.meta.hot.dispose(async () => {',
    '    await assetServer.close()',
    '    server.closeAllConnections()',
    '    await new Promise((resolve) => server.close(resolve))',
    "    await gate('dispose')",
    '  })',
    '}',
    '',
    'function toFetchHeaders(headers) {',
    '  let result = new Headers()',
    '  for (let [name, value] of Object.entries(headers)) {',
    '    if (value === undefined) continue',
    '    if (Array.isArray(value)) {',
    '      for (let item of value) result.append(name, item)',
    '    } else {',
    '      result.set(name, value)',
    '    }',
    '  }',
    '  return result',
    '}',
    '',
    'async function writeFetchResponse(response, fetchResponse) {',
    '  response.writeHead(fetchResponse.status, Object.fromEntries(fetchResponse.headers))',
    '  if (!fetchResponse.body) {',
    '    response.end()',
    '    return',
    '  }',
    '  let reader = fetchResponse.body.getReader()',
    '  try {',
    '    while (true) {',
    '      let { done, value } = await reader.read()',
    '      if (done) break',
    '      response.write(value)',
    '    }',
    '  } finally {',
    '    response.end()',
    '    reader.releaseLock()',
    '  }',
    '}',
    '',
    'async function gate(name) {',
    '  if (gateUrl) await fetch(`${gateUrl}/${name}`)',
    '}',
    '',
  ].join('\n')
}
async function writeWorkspacePackageLinks(rootDir: string, packageNames: string[]): Promise<void> {
  await Promise.all(
    packageNames.map(async (packageName) => {
      let packagePath = path.join(workspaceDir, 'packages', packageName.replace('@remix-run/', ''))
      let linkPath = path.join(rootDir, 'node_modules', ...packageName.split('/'))
      await fs.mkdir(path.dirname(linkPath), { recursive: true })
      await fs.symlink(packagePath, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
    }),
  )
}

async function createHmrTestServer(
  fixture: HmrFixture,
  options: { errorOverlay?: boolean } = {},
): Promise<HmrTestServer> {
  let appDir = path.relative(workspaceDir, path.join(fixture.rootDir, 'app'))
  let hmrEventStream: ReturnType<typeof createTestHmrEventStream> | undefined
  let browserHmrFileEventHandlers = new Set<BrowserHmrFileEventHandler>()
  let browserUpdateWaiters = new Map<string, Array<() => void>>()
  let browserHmrWatcher: FSWatcher | undefined
  let pendingBrowserHmrEvents = Promise.resolve()

  let createCurrentAssetServer = () =>
    createAssetServer({
      allowPackages: ['remix'],
      allowFiles: [`${appDir}/**`],
      basePath: '/assets',
      mounts: {
        app: appDir,
        npm: 'node_modules',
        polyfill: 'packages/multiple-import-maps-polyfill/src',
      },
      hmr: {
        channel: () => ({
          close() {
            browserHmrFileEventHandlers.clear()
          },
          onFileEvents(handler) {
            browserHmrFileEventHandlers.add(handler)
            return () => {
              browserHmrFileEventHandlers.delete(handler)
            }
          },
          updateWatchedFiles() {},
          url: '/hmr/events',
        }),
        moduleImporter: './packages/multiple-import-maps-polyfill/src/index.ts',
        ...(options.errorOverlay ? { errorOverlay: true } : undefined),
      },
      onError() {},
      rootDir: workspaceDir,
      watch: {
        poll: true,
        pollInterval: 50,
      },
    })
  let assetServer: AssetServer | undefined = createCurrentAssetServer()

  async function startAssets(): Promise<void> {
    if (assetServer) return
    hmrEventStream = createTestHmrEventStream()
    assetServer = createCurrentAssetServer()
    await startBrowserHmrWatcher()
  }

  async function stopAssets(): Promise<void> {
    await browserHmrWatcher?.close()
    browserHmrWatcher = undefined
    await pendingBrowserHmrEvents
    await assetServer?.close()
    assetServer = undefined
    hmrEventStream?.close()
    hmrEventStream = undefined
  }

  hmrEventStream = createTestHmrEventStream()
  await startBrowserHmrWatcher()

  let server = http.createServer(async (request, response) => {
    try {
      await handleRequest(request, response, fixture, assetServer, hmrEventStream)
    } catch (error) {
      response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      response.end(error instanceof Error ? error.stack : String(error))
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, () => {
      server.off('error', reject)
      resolve()
    })
  })

  let address = server.address()
  assert.ok(address && typeof address === 'object')

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    getScriptEntry(filePath) {
      if (!assetServer) throw new Error('Asset server is not running')
      return assetServer.getScriptEntry(filePath)
    },
    async restartAssets() {
      await stopAssets()
      await startAssets()
    },
    sendHmrEvent(payload) {
      hmrEventStream?.send(payload)
    },
    startAssets,
    stopAssets,
    async close() {
      await stopAssets()
      if (!server.listening) return

      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error)
          else resolve()
        })
        server.closeAllConnections()
      })
    },
    waitForBrowserUpdate(pathname) {
      return new Promise((resolve) => {
        let waiters = browserUpdateWaiters.get(pathname) ?? []
        waiters.push(resolve)
        browserUpdateWaiters.set(pathname, waiters)
      })
    },
  }

  async function startBrowserHmrWatcher(): Promise<void> {
    if (browserHmrWatcher) return

    browserHmrWatcher = watch(fixture.rootDir, {
      // Match node-hmr's write stabilization so Chokidar does not drop rapid edits.
      awaitWriteFinish: {
        pollInterval: 10,
        stabilityThreshold: 10,
      },
      ignoreInitial: true,
      interval: 50,
      usePolling: true,
    })

    // Match node-hmr's duplicate change suppression. A poll that lands between a write's truncate
    // and its data reports the change again on the next poll, with identical stats, which would
    // apply one edit as two HMR updates.
    let changeStatsByFilePath = new Map<string, string>()
    browserHmrWatcher.on('all', (event, filePath, stats) => {
      if (event !== 'add' && event !== 'change' && event !== 'unlink') return
      if (event === 'change' && stats) {
        let { birthtimeMs, ctimeMs, ino, mtimeMs, size } = stats
        let changeStats = [birthtimeMs, ctimeMs, ino, mtimeMs, size].join(':')
        if (changeStatsByFilePath.get(filePath) === changeStats) return
        changeStatsByFilePath.set(filePath, changeStats)
      }
      pendingBrowserHmrEvents = pendingBrowserHmrEvents
        .then(() => handleBrowserHmrFileEvent({ event, filePath }))
        .catch((error: unknown) => {
          console.error(error)
        })
    })

    await once(browserHmrWatcher, 'ready')
  }

  async function handleBrowserHmrFileEvent(event: BrowserHmrFileEvent): Promise<void> {
    let filePath = await getWatchEventFilePath(event.filePath)
    let normalizedEvent = { ...event, filePath }

    for (let handleFileEvents of browserHmrFileEventHandlers) {
      let browserHmrEvents = await handleFileEvents([normalizedEvent])
      for (let browserHmrEvent of browserHmrEvents) {
        if (browserHmrEvent.type === 'reload') {
          hmrEventStream?.send({ type: 'browser:reload' })
          continue
        }

        hmrEventStream?.send({
          data: browserHmrEvent.data,
          type: 'browser:update',
        })
        for (let updatePath of getBrowserHmrUpdatePaths(browserHmrEvent.data)) {
          let waiters = browserUpdateWaiters.get(updatePath)
          if (!waiters) continue
          browserUpdateWaiters.delete(updatePath)
          for (let resolve of waiters) resolve()
        }
      }
    }
  }
}

function getBrowserHmrUpdatePaths(data: Record<string, unknown>): string[] {
  let paths: string[] = []
  for (let payload of Object.values(data)) {
    if (typeof payload !== 'object' || payload === null || !('updates' in payload)) continue
    if (!Array.isArray(payload.updates)) continue
    for (let update of payload.updates) {
      if (typeof update !== 'object' || update === null || !('path' in update)) continue
      if (typeof update.path === 'string') paths.push(update.path)
    }
  }
  return paths
}

async function getWatchEventFilePath(filePath: string): Promise<string> {
  try {
    return await fs.realpath(filePath)
  } catch (error) {
    if (!isNoEntityError(error)) throw error
    return path.join(await fs.realpath(path.dirname(filePath)), path.basename(filePath))
  }
}

function isNoEntityError(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    'code' in error &&
    ((error as NodeJS.ErrnoException).code === 'ENOENT' ||
      (error as NodeJS.ErrnoException).code === 'ENOTDIR')
  )
}

async function startNodeHmrFixtureServer(fixture: NodeHmrFixture): Promise<NodeHmrTestServer> {
  let { NODE_PATH: _nodePath, ...env } = process.env
  let childPortFile = path.join(fixture.rootDir, 'child-port.txt')
  let child = spawn(process.execPath, ['dev.ts'], {
    cwd: fixture.rootDir,
    env: {
      ...env,
      NODE_ENV: 'development',
      ...(fixture.devProxy ? { CHILD_PORT_FILE: childPortFile, TEST_CHILD_SERVER_PORT: '0' } : {}),
      NO_COLOR: '1',
      TEST_SERVER_PORT: '0',
      TEST_SERVER_PORT_FILE: path.join(fixture.rootDir, 'server-port.txt'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let readyEvents: Array<{ pid: number; port: number }> = []
  let proxyReadyEvents: Array<{ pid: number; port: number }> = []
  let lineBuffer = ''
  let processOutput = ''
  let exit: { code: number | null; signal: NodeJS.Signals | null } | null = null
  let closePromise: Promise<void> | undefined
  let stateWaiters = new Set<() => void>()

  function notifyStateWaiters() {
    for (let waiter of stateWaiters) waiter()
  }

  child.stdout?.setEncoding('utf-8')
  child.stdout?.on('data', (chunk: string) => {
    processOutput += chunk
    lineBuffer += chunk

    let lines = lineBuffer.split('\n')
    lineBuffer = lines.pop() ?? ''

    for (let line of lines) {
      let event = parseReadyEvent(line)
      if (event !== null) {
        readyEvents.push(event)
        continue
      }

      let proxyEvent = parseProxyReadyEvent(line)
      if (proxyEvent !== null) {
        proxyReadyEvents.push(proxyEvent)
      }
    }
    notifyStateWaiters()
  })

  child.stderr?.setEncoding('utf-8')
  child.stderr?.on('data', (chunk: string) => {
    processOutput += chunk
    notifyStateWaiters()
  })

  child.once('exit', (code, signal) => {
    exit = { code, signal }
    notifyStateWaiters()
  })

  let ready = fixture.devProxy ? await waitForProxyReady() : await waitForReadyEvent(0)
  if (fixture.devProxy) await waitForReadyEvent(0)

  return {
    baseUrl: `http://127.0.0.1:${ready.port}`,
    async close() {
      closePromise ??= stopProcess(child)
      await closePromise
    },
    get output() {
      return processOutput
    },
    get readyCount() {
      return readyEvents.length
    },
    waitForOutput(pattern) {
      let fromIndex = processOutput.length
      return waitForState(
        () => pattern.test(processOutput.slice(fromIndex)),
        `Timed out waiting for fixture output matching ${pattern}`,
      )
    },
    waitForReady: waitForReadyEvent,
  }

  // Resolves once `check()` passes after process output, and rejects if the process exits first.
  function waitForState(check: () => boolean, message: string): Promise<void> {
    let { promise, resolve, reject } = Promise.withResolvers<void>()
    let fail = () => reject(new Error(`${message}${getExitText()}\n${processOutput}`))
    let update = () => {
      if (check()) resolve()
      else if (exit) fail()
    }
    let timeout = setTimeout(fail, consoleMessageTimeout)
    stateWaiters.add(update)
    update()
    let result = promise.finally(() => {
      clearTimeout(timeout)
      stateWaiters.delete(update)
    })
    void result.catch(() => {})
    return result
  }

  function getExitText(): string {
    return exit ? ` Process exited with code ${exit.code} and signal ${exit.signal}.` : ''
  }

  async function waitForReadyEvent(index: number): Promise<{ pid: number; port: number }> {
    await waitForState(
      () => readyEvents[index] !== undefined,
      'Timed out waiting for node-hmr fixture server.',
    )

    let event = readyEvents[index]
    assert.ok(event)
    return event
  }

  async function waitForProxyReady(): Promise<{ pid: number; port: number }> {
    await waitForState(
      () => proxyReadyEvents[0] !== undefined,
      'Timed out waiting for node-hmr proxy server.',
    )
    let event = proxyReadyEvents[0]
    assert.ok(event)
    return event
  }
}

// Lets fixture processes wait at named points until the test releases them.
async function createFixtureGateServer() {
  let holds = new Map<string, { arrived(): void; released: Promise<void> }>()
  let server = http.createServer(async (request, response) => {
    let name = request.url?.slice(1) ?? ''
    let hold = holds.get(name)
    holds.delete(name)
    hold?.arrived()
    await hold?.released
    response.writeHead(204, { Connection: 'close' })
    response.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  let address = server.address()
  assert.ok(address && typeof address === 'object')

  return {
    async close() {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    },
    // Blocks the next request to the named gate until `release()`.
    hold(name: string) {
      let arrived = Promise.withResolvers<void>()
      let released = Promise.withResolvers<void>()
      holds.set(name, { arrived: arrived.resolve, released: released.promise })
      return {
        arrived: withFailureBound(arrived.promise, `Timed out waiting for fixture gate ${name}`),
        release: released.resolve,
      }
    },
    url: `http://127.0.0.1:${address.port}`,
  }
}

function withFailureBound<value>(promise: Promise<value>, message: string): Promise<value> {
  let timeout: ReturnType<typeof setTimeout> | undefined
  let bounded = Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error(message)), consoleMessageTimeout)
    }),
  ]).finally(() => clearTimeout(timeout))
  void bounded.catch(() => {})
  return bounded
}

async function handleRequest(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  fixture: HmrFixture,
  assetServer: AssetServer | undefined,
  hmrEventStream: ReturnType<typeof createTestHmrEventStream> | undefined,
): Promise<void> {
  let host = request.headers.host ?? '127.0.0.1'
  let url = new URL(request.url ?? '/', `http://${host}`)

  if (url.pathname === '/') {
    if (!assetServer) {
      response.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' })
      response.end('Asset server is not running')
      return
    }

    let headers = {
      'Cache-Control': 'no-cache',
      'Content-Type': 'text/html; charset=utf-8',
    }
    if (fixture.renderDocument) {
      await writeFetchResponse(
        response,
        new Response(await fixture.renderDocument(assetServer), { headers }),
      )
      return
    }
    response.writeHead(200, headers)
    response.end(await fs.readFile(path.join(fixture.rootDir, 'index.html'), 'utf-8'))
    return
  }

  if (hmrEventStream && url.pathname === '/hmr/events') {
    await writeFetchResponse(response, hmrEventStream.connect())
    return
  }

  if (assetServer && url.pathname.startsWith('/assets/')) {
    let assetResponse = await assetServer.fetch(
      new Request(url, {
        headers: toFetchHeaders(request.headers),
        method: request.method,
      }),
    )
    if (assetResponse) {
      await writeFetchResponse(response, assetResponse)
      return
    }
  }

  response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
  response.end('Not Found')
}

function createTestHmrEventStream() {
  let clients = new Set<ReadableStreamDefaultController<Uint8Array>>()
  let encoder = new TextEncoder()

  let send = (payload: HmrPayload | { data: Record<string, unknown>; type: 'browser:update' }) => {
    let event = encoder.encode(`data: ${JSON.stringify(payload)}\n\n`)
    for (let client of clients) client.enqueue(event)
  }

  return {
    close() {
      for (let client of clients) client.close()
      clients.clear()
    },
    connect() {
      let client: ReadableStreamDefaultController<Uint8Array>
      let stream = new ReadableStream<Uint8Array>({
        start(controller) {
          client = controller
          clients.add(controller)
          controller.enqueue(encoder.encode(': connected\n\n'))
        },
        cancel() {
          clients.delete(client)
        },
      })

      return new Response(stream, {
        headers: {
          'Cache-Control': 'no-cache',
          'Content-Type': 'text/event-stream; charset=utf-8',
        },
      })
    },
    send,
  }
}

function toFetchHeaders(headers: http.IncomingHttpHeaders): Headers {
  let result = new Headers()

  for (let [name, value] of Object.entries(headers)) {
    if (value === undefined) continue
    if (Array.isArray(value)) {
      for (let item of value) result.append(name, item)
    } else {
      result.set(name, value)
    }
  }

  return result
}

async function writeFetchResponse(
  response: http.ServerResponse,
  fetchResponse: Response,
): Promise<void> {
  response.writeHead(fetchResponse.status, Object.fromEntries(fetchResponse.headers))

  if (!fetchResponse.body) {
    response.end()
    return
  }

  let reader = fetchResponse.body.getReader()
  try {
    while (true) {
      let { done, value } = await reader.read()
      if (done) break
      response.write(value)
    }
  } finally {
    response.end()
    reader.releaseLock()
  }
}

function waitForConsoleMessage(
  page: TestPage,
  text: string,
  options: { signal?: AbortSignal; startAfterNavigation?: boolean } = {},
): Promise<void> {
  attachPageDiagnostics(page)
  let startedAt = Date.now()
  let promise = new Promise<void>((resolve, reject) => {
    let consoleMessages: string[] = []
    let pageErrors: string[] = []
    // Server frame reloads wait for a node-hmr restart, which can be slow on CI.
    let timeoutMs =
      text === '[remix] HMR connected' || text === 'Server frame reload complete'
        ? hmrConnectionTimeout
        : consoleMessageTimeout
    let timeout: ReturnType<typeof setTimeout> | undefined

    function startTimeout() {
      startedAt = Date.now()
      timeout = setTimeout(() => {
        rejectWait(
          new Error(
            [
              `Timed out after ${Date.now() - startedAt}ms waiting for console message: ${text}`,
              ...consoleMessages.map((message) => `console: ${message}`),
              ...pageErrors.map((message) => `pageerror: ${message}`),
              formatPageDiagnostics(page),
            ].join('\n'),
          ),
        )
      }, timeoutMs)
    }

    if (options.startAfterNavigation) {
      page.on('framenavigated', handleNavigation)
    } else {
      startTimeout()
    }

    page.on('close', handlePageClose)
    page.on('console', handleConsole)
    page.on('pageerror', handlePageError)
    options.signal?.addEventListener('abort', handleAbort, { once: true })

    if (options.signal?.aborted) handleAbort()

    function cleanup() {
      clearTimeout(timeout)
      page.off('framenavigated', handleNavigation)
      page.off('close', handlePageClose)
      page.off('console', handleConsole)
      page.off('pageerror', handlePageError)
      options.signal?.removeEventListener('abort', handleAbort)
    }

    function rejectWait(error: Error) {
      cleanup()
      reject(error)
    }

    function handleAbort() {
      let reason = options.signal?.reason
      rejectWait(reason instanceof Error ? reason : new Error(`Cancelled console wait: ${text}`))
    }

    function handlePageClose() {
      rejectWait(new Error(`Page closed while waiting for console message: ${text}`))
    }

    function handleNavigation(frame: { parentFrame(): unknown }) {
      if (frame.parentFrame() !== null) return
      page.off('framenavigated', handleNavigation)
      startTimeout()
    }

    function handleConsole(message: { text(): string }) {
      consoleMessages.push(message.text())
      if (message.text().includes(text)) {
        cleanup()
        resolve()
      }
    }

    function handlePageError(error: Error) {
      pageErrors.push(error.stack ?? error.message)
    }
  })

  // A triggering operation may fail before the test awaits this promise.
  // Keep that later rejection attached to the named test instead of crashing the worker.
  void promise.catch(() => {})
  return promise
}

async function navigateToHmrPage(page: TestPage) {
  let controller = new AbortController()
  let connected = waitForConsoleMessage(page, '[remix] HMR connected', {
    signal: controller.signal,
    // The document request has its own navigation deadline; HMR starts after it commits.
    startAfterNavigation: true,
  })

  try {
    let [response] = await Promise.all([page.goto('/'), connected])
    // The event stream can connect before the fixture and its lazy module importer are ready.
    await page.waitForFunction(
      () => document.documentElement.dataset.hmrReady === 'true',
      undefined,
      { timeout: hmrConnectionTimeout },
    )
    return response
  } catch (error) {
    let message = error instanceof Error ? error.message : String(error)
    throw new Error(`Failed to initialize HMR fixture: ${message}\n${formatPageDiagnostics(page)}`)
  } finally {
    controller.abort(new Error('Navigation ended before the HMR connection wait completed'))
  }
}

function assertNoConsoleMessage(page: TestPage, text: string): void {
  let diagnostics = attachPageDiagnostics(page)
  assert.equal(
    diagnostics.consoleMessages.some((message) => message.includes(text)),
    false,
  )
}

function waitForNavigation(page: TestPage): Promise<void> {
  attachPageDiagnostics(page)
  let promise = new Promise<void>((resolve, reject) => {
    let timeout = setTimeout(() => {
      cleanup()
      reject(new Error(`Timed out waiting for page navigation\n${formatPageDiagnostics(page)}`))
    }, consoleMessageTimeout)

    page.on('close', handlePageClose)
    page.on('framenavigated', handleFrameNavigated)

    function cleanup() {
      clearTimeout(timeout)
      page.off('close', handlePageClose)
      page.off('framenavigated', handleFrameNavigated)
    }

    function handlePageClose() {
      cleanup()
      reject(new Error('Page closed while waiting for navigation'))
    }

    function handleFrameNavigated(frame: { parentFrame(): unknown }) {
      if (frame.parentFrame() !== null) return
      cleanup()
      resolve()
    }
  })

  // File updates can fail before the test awaits this promise.
  void promise.catch(() => {})
  return promise
}

async function ignoreAbortedNavigation(navigation: Promise<unknown>): Promise<void> {
  try {
    await navigation
  } catch (error) {
    if (error instanceof Error && error.message.includes('net::ERR_ABORTED')) return
    throw error
  }
}

function monitorLocalRequestFailures(
  page: TestPage,
  baseUrl: string,
): { assertNone(diagnostics?: string): Promise<void> } {
  let origin = new URL(baseUrl).origin
  let failures: string[] = []
  let failureDetails: Array<Promise<void>> = []

  page.on('response', (response) => {
    let url = new URL(response.url())
    if (url.origin !== origin) return
    if (response.status() < 400) return

    failureDetails.push(
      response
        .text()
        .then((body) => {
          failures.push(`${response.status()} ${url.pathname}${url.search}\n${body.slice(0, 500)}`)
        })
        .catch(() => {
          failures.push(`${response.status()} ${url.pathname}${url.search}`)
        }),
    )
  })

  page.on('requestfailed', (request) => {
    let url = new URL(request.url())
    if (url.origin !== origin) return

    let failureText = request.failure()?.errorText
    // Reloading cancels in-flight requests in both Chromium and Firefox.
    if (failureText === 'net::ERR_ABORTED' || failureText === 'NS_BINDING_ABORTED') return

    let reason = failureText ? ` (${failureText})` : ''
    failures.push(`${request.method()} ${url.pathname}${url.search}${reason}`)
  })

  return {
    async assertNone(diagnostics?: string) {
      await Promise.all(failureDetails)
      let message = failures.join('\n')
      if (message && diagnostics) {
        message += `\n\nDev server output:\n${diagnostics}`
      }
      assert.equal(message, '')
    },
  }
}

async function waitForText(page: TestPage, selector: string, text: string): Promise<void> {
  attachPageDiagnostics(page)
  try {
    await page.waitForFunction(
      ({ selector, text }) => document.querySelector(selector)?.textContent?.trim() === text,
      { selector, text },
      { timeout: 10_000 },
    )
  } catch (error) {
    let actualText = await page
      .locator(selector)
      .textContent({ timeout: 100 })
      .catch(() => '<missing>')
    let bodyText = await page
      .locator('body')
      .textContent({ timeout: 100 })
      .catch(() => '<missing body>')
    let message = error instanceof Error ? error.message : String(error)
    throw new Error(
      [
        `Timed out waiting for text: ${selector} = ${JSON.stringify(text)}`,
        `Actual text: ${JSON.stringify(actualText?.trim())}`,
        `Body text: ${JSON.stringify(bodyText?.trim().slice(0, 1000))}`,
        message,
        formatPageDiagnostics(page),
      ].join('\n'),
    )
  }
}

async function waitForComputedStyle(
  page: TestPage,
  selector: string,
  property: string,
  value: string,
): Promise<void> {
  await page.waitForFunction(
    ({ selector, property, value }) => {
      let element = document.querySelector(selector)
      return element && getComputedStyle(element).getPropertyValue(property) === value
    },
    { selector, property, value },
    { timeout: 5000 },
  )
}

function waitForStylesheetResponse(
  page: TestPage,
  status: number,
  options: { pathname?: string; timeout?: number } = {},
) {
  return page.waitForResponse(
    (response) => {
      let url = new URL(response.url())
      return (
        url.pathname === (options.pathname ?? '/assets/app/styles.css') &&
        url.searchParams.has('t') &&
        response.status() === status
      )
    },
    { timeout: options.timeout ?? 5000 },
  )
}

async function getStylesheetLinkHasTimestamp(page: TestPage, pathname: string): Promise<boolean> {
  return page.evaluate((pathname) => {
    let link = Array.from(document.querySelectorAll('link[rel="stylesheet"]')).find((link) => {
      let url = new URL((link as HTMLLinkElement).href)
      return url.pathname === pathname
    })

    return link instanceof HTMLLinkElement && new URL(link.href).searchParams.has('t')
  }, pathname)
}

async function get(page: TestPage, pathname: string): Promise<void> {
  let response = await page.request.get(pathname)
  assert.ok(response.ok())
}

async function waitForStylesheetLinkCount(
  page: TestPage,
  pathname: string,
  count: number,
): Promise<void> {
  await page.waitForFunction(
    ({ count, pathname }) =>
      Array.from(document.querySelectorAll('link[rel="stylesheet"]')).filter((link) => {
        let url = new URL((link as HTMLLinkElement).href)
        return url.pathname === pathname
      }).length === count,
    { count, pathname },
    { timeout: 5000 },
  )
}

function parseReadyEvent(line: string): { pid: number; port: number } | null {
  try {
    let event: unknown = JSON.parse(line)
    if (
      typeof event === 'object' &&
      event !== null &&
      'type' in event &&
      event.type === 'ready' &&
      'port' in event &&
      typeof event.port === 'number' &&
      'pid' in event &&
      typeof event.pid === 'number'
    ) {
      return {
        pid: event.pid,
        port: event.port,
      }
    }
  } catch {
    // Ignore non-JSON process output.
  }

  return null
}

function parseProxyReadyEvent(line: string): { pid: number; port: number } | null {
  try {
    let event: unknown = JSON.parse(line)
    if (
      typeof event === 'object' &&
      event !== null &&
      'type' in event &&
      event.type === 'proxy-ready' &&
      'port' in event &&
      typeof event.port === 'number' &&
      'pid' in event &&
      typeof event.pid === 'number'
    ) {
      return { pid: event.pid, port: event.port }
    }
  } catch {
    // Ignore non-JSON process output.
  }

  return null
}

async function stopProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return

  if (process.platform === 'win32' && child.pid !== undefined) {
    // Windows does not run SIGTERM handlers, so stop the child server as well as its parent.
    await Promise.all([
      once(child, 'exit'),
      promisify(execFile)('taskkill', ['/pid', String(child.pid), '/T', '/F']),
    ])
    return
  }

  await new Promise<void>((resolve) => {
    let timeout = setTimeout(() => {
      child.kill('SIGKILL')
      resolve()
    }, 5_000)

    child.once('exit', () => {
      clearTimeout(timeout)
      resolve()
    })

    child.kill('SIGTERM')
  })
}

async function write(rootDir: string, rel: string, content: string): Promise<void> {
  let filePath = path.join(rootDir, rel)
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await writeFileAtomically(filePath, content)
}

// Under load, a watcher poll between writeFile's truncate and its data reports an empty module,
// which turns an HMR update into a reload or restart. Renaming a complete file avoids that state.
async function writeFileAtomically(filePath: string, content: string): Promise<void> {
  let temporaryPath = `${filePath}.tmp`
  await fs.writeFile(temporaryPath, content)
  await fs.rename(temporaryPath, filePath)
}
