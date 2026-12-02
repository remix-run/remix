import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'

import * as pagefind from 'pagefind'
import * as assert from 'remix/assert'
import { createTestServer } from 'remix/node-fetch-server/test'
import { describe, it } from 'remix/test'

import { loadDocsNavigationItems } from './actions/guides/markdown-chapters.tsx'
import { createAssetServer } from './assets.ts'
import { buildRegistry } from './data/registry.ts'
import { createDocsRouter } from './router.ts'

describe('Docs search', () => {
  it('groups Guides, Packages, and APIs and navigates across their results', async (t) => {
    let pagefindAssetsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'remix-docs-search-'))
    t.after(() => fs.rm(pagefindAssetsDir, { recursive: true, force: true }))
    let assetServer = createAssetServer()
    t.after(() => assetServer.close())
    let router = createDocsRouter({
      assetServer,
      docsContext: {
        docFiles: [],
        docFilesLookup: new Map(),
        registry: buildRegistry([], await loadDocsNavigationItems()),
      },
      pagefindAssetsDir,
    })

    let { index, errors } = await pagefind.createIndex()
    t.after(() => pagefind.close())
    assert.ok(index, errors.join('\n'))
    let guide = await router.fetch(new Request('http://localhost/interactivity/'))
    assert.equal(guide.status, 200)
    assert.deepEqual(
      (await index.addHTMLFile({ url: '/interactivity/', content: await guide.text() })).errors,
      [],
    )
    assert.deepEqual(
      (
        await index.addHTMLFile({
          url: '/api/component/function/prefetch/',
          content: `<html lang="en"><body><main data-pagefind-body data-pagefind-filter="section:API Reference">
            <h1>prefetch</h1>
            <h2 id="timing">Prefetch timing</h2><p>Call prefetch when there is spare bandwidth.</p>
            <h2 id="options">Prefetch options</h2><p>Control when to warm a destination.</p>
          </main></body></html>`,
        })
      ).errors,
      [],
    )
    assert.deepEqual(
      (
        await index.addHTMLFile({
          url: '/api/component/',
          content: `<html lang="en"><body data-pagefind-filter="section:API Reference"><main data-pagefind-body>
            <header data-pagefind-filter="kind:Package Overview"></header>
            <h1>remix/component</h1>
            <h2 id="intent">Prefetch by intent</h2><p>Use prefetch to warm a destination.</p>
            <h2 id="viewport">Prefetch in the viewport</h2><p>Use prefetch as links scroll into view.</p>
            <h2 id="overrides">Prefetch overrides</h2><p>Use prefetch with a custom scheduler.</p>
            <h2 id="diagnostics">Prefetch diagnostics</h2><p>Inspect resource requests.</p>
          </main></body></html>`,
        })
      ).errors,
      [],
    )
    assert.deepEqual((await index.writeFiles({ outputPath: pagefindAssetsDir })).errors, [])

    let page = await t.serve(await createTestServer(router.fetch))
    await page.goto('/')
    let trigger = page.locator('#docs-search-button')
    await trigger.click()
    let modal = page.getByRole('dialog', { name: 'search' })
    let input = modal.getByRole('searchbox')
    await input.fill('prefetch')

    let guideResult = modal.getByRole('link', { name: 'Interactivity', exact: true })
    let readmeResult = modal.getByRole('link', { name: 'remix/component', exact: true })
    let apiResult = modal.getByRole('link', { name: 'prefetch', exact: true })
    await guideResult.waitFor()
    await readmeResult.waitFor()
    await apiResult.waitFor()
    assert.deepEqual(await modal.getByRole('heading').allTextContents(), [
      'Guides',
      'Packages',
      'APIs',
    ])
    assert.deepEqual(
      await modal.getByRole('region', { name: 'Packages' }).getByRole('link').allTextContents(),
      ['remix/component', 'Prefetch by intent', 'Prefetch in the viewport', 'Prefetch overrides'],
    )
    assert.deepEqual(
      await modal.getByRole('region', { name: 'APIs' }).getByRole('link').allTextContents(),
      ['prefetch'],
    )
    let section = modal.getByRole('link', { name: 'Prefetch links before navigation' })
    assert.equal(
      new URL((await section.getAttribute('href')) ?? '').hash,
      '#prefetch-links-before-navigation',
    )

    await input.press('ArrowDown')
    await guideResult.and(page.locator(':focus')).waitFor()
    await page.keyboard.press('ArrowDown')
    await section.and(page.locator(':focus')).waitFor()
    await page.keyboard.press('ArrowDown')
    await readmeResult.and(page.locator(':focus')).waitFor()
    await page.keyboard.press('ArrowDown')
    let readmeHeading = modal.getByRole('link', { name: 'Prefetch by intent' })
    await readmeHeading.and(page.locator(':focus')).waitFor()
    await page.keyboard.press('ArrowDown')
    let readmeViewportHeading = modal.getByRole('link', { name: 'Prefetch in the viewport' })
    await readmeViewportHeading.and(page.locator(':focus')).waitFor()
    await page.keyboard.press('ArrowDown')
    let readmeLastHeading = modal.getByRole('link', { name: 'Prefetch overrides' })
    await readmeLastHeading.and(page.locator(':focus')).waitFor()
    await page.keyboard.press('ArrowDown')
    await apiResult.and(page.locator(':focus')).waitFor()
    await page.keyboard.press('ArrowUp')
    await readmeLastHeading.and(page.locator(':focus')).waitFor()

    await input.fill('component')
    let guides = modal.getByRole('region', { name: 'Guides' })
    await guides
      .locator('.pf-result-excerpt mark')
      .filter({ hasText: 'component' })
      .first()
      .waitFor()
    assert.equal(await guides.locator('li > ul').getByRole('link').count(), 3)

    await input.fill('bandwidth')
    await modal.locator('.pf-result-excerpt mark').filter({ hasText: 'bandwidth' }).waitFor()
    assert.deepEqual(await modal.getByRole('heading').allTextContents(), ['APIs'])

    await page.keyboard.press('Escape')
    await modal.waitFor({ state: 'hidden' })
    await trigger.and(page.locator(':focus[aria-expanded="false"]')).waitFor()
    await trigger.click()
    assert.equal(await input.inputValue(), '')

    await input.fill('prefetch')
    await section.click()
    await page.waitForURL('**/interactivity/#prefetch-links-before-navigation')
    await page.getByRole('heading', { name: 'Interactivity', level: 1 }).waitFor()
    await trigger.click()
    await input.fill('prefetch')
    await readmeResult.waitFor()
  })
})
