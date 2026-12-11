import * as path from 'node:path'
import { createAssetServer } from '@remix-run/assets'
import { createTestServer } from '@remix-run/node-fetch-server/test'
import { expect } from '@remix-run/assert'
import { describe, it, type TestContext } from '@remix-run/test'
import type { Page } from 'playwright'

async function openFixture(t: TestContext) {
  let assets = createAssetServer({
    rootDir: path.resolve(import.meta.dirname, '../..'),
    basePath: '/assets',
    mounts: { packages: '..', npm: '../../node_modules' },
    allowFiles: ['src/**'],
    allowPackages: ['@remix-run/component', '@remix-run/data-schema', 'tabbable'],
    watch: false,
  })
  t.after(() => assets.close())
  let entry = await assets.getScriptEntry(path.join(import.meta.dirname, 'fast-click.fixture.tsx'))
  let page = await t.serve(
    await createTestServer(async (request) => {
      let asset = await assets.fetch(request)
      if (asset) return asset
      return new Response(
        `<!doctype html><html><head><meta name="viewport" content="width=device-width"><script type="importmap">${JSON.stringify(entry.importMap)}</script></head><body style="margin: 0; padding: 40px"><script type="module" src="${entry.href}"></script></body></html>`,
        { headers: { 'Content-Type': 'text/html' } },
      )
    }),
  )
  await page.goto('/')
  await page.locator('#early').waitFor()
  // Keep short presses short even if the runner stalls between browser commands.
  // Pause after the installed time so setup doesn't race the machine's clock.
  await page.clock.install({ time: '2026-01-01' })
  await page.clock.pauseAt('2026-01-02')
  return page
}

function log(page: Page) {
  return page.evaluate(() => window.log)
}

async function moveTo(page: Page, selector: string) {
  let box = await page.locator(selector).boundingBox()
  if (!box) throw new Error(`Missing geometry for ${selector}`)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
}

describe('independent fast click with real browser input', () => {
  it('clicks before feedback when fast click is first', async (t) => {
    let page = await openFixture(t)
    await moveTo(page, '#early')
    await page.mouse.down()
    expect(await log(page)).toEqual(['click', 'start'])
    await page.mouse.up()
    expect(await log(page)).toEqual(['click', 'start', 'end'])
  })

  it('clicks after feedback when fast click is last', async (t) => {
    let page = await openFixture(t)
    await moveTo(page, '#feedback')
    await page.mouse.down()
    expect(await log(page)).toEqual(['start', 'click'])
    await page.mouse.up()
    expect(await log(page)).toEqual(['start', 'click', 'end'])
  })

  it('performs both actions when fast click precedes long press', async (t) => {
    let page = await openFixture(t)
    await moveTo(page, '#long')
    await page.mouse.down()
    expect(await log(page)).toEqual(['click'])
    await page.clock.runFor(500)
    expect(await log(page)).toEqual(['click', 'long'])
    await page.mouse.up()
    expect(await log(page)).toEqual(['click', 'long', 'cancel'])
    // Collection must not disconnect the release-click guard from its cleanup controller.
    await page.requestGC()
    await page.clock.runFor(1)
    await page.mouse.down()
    await page.mouse.up()
    expect(await log(page)).toEqual(['click', 'long', 'cancel', 'click', 'end'])
  })

  it('performs both actions when long press precedes fast click', async (t) => {
    let page = await openFixture(t)
    await moveTo(page, '#reverse-long')
    await page.mouse.down()
    expect(await log(page)).toEqual(['click'])
    await page.clock.runFor(500)
    await page.mouse.up()
    expect(await log(page)).toEqual(['click', 'long', 'cancel'])
  })

  it('still lets standalone long press consume its release click', async (t) => {
    let page = await openFixture(t)
    await moveTo(page, '#plain-long')
    await page.mouse.down()
    expect(await log(page)).toEqual([])
    await page.clock.runFor(500)
    await page.mouse.up()
    expect(await log(page)).toEqual(['long'])
  })

  it('suppresses the release click when clicking removes a preceding mixin', async (t) => {
    let page = await openFixture(t)
    await moveTo(page, '#changing')
    await page.mouse.down()
    await page.locator('#changing[data-updated]').waitFor()
    await page.mouse.up()
    expect(await log(page)).toEqual(['start', 'click', 'end'])
  })
})
