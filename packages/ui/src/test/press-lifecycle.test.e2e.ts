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
  let entry = await assets.getScriptEntry(
    path.join(import.meta.dirname, 'press-lifecycle.fixture.tsx'),
  )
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
  await page.locator('#plain').waitFor()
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

describe('press lifecycle browser interactions', () => {
  it('completes a mouse hold after its start handler removes itself', async (t) => {
    let page = await openFixture(t)
    await moveTo(page, '#changing')
    await page.mouse.down()
    await page.locator('#changing[data-updated]').waitFor()
    await page.waitForFunction(() => window.log.includes('long'))
    await page.mouse.up()
    expect(await log(page)).toEqual(['start', 'long', 'cancel'])
  })

  it('clicks once on a short press after its start handler removes itself', async (t) => {
    let page = await openFixture(t)
    // Pause after the installed time so setup doesn't race the machine's clock.
    await page.clock.install({ time: '2026-01-01' })
    await page.clock.pauseAt('2026-01-02')
    await moveTo(page, '#changing')
    await page.mouse.down()
    await page.locator('#changing[data-updated]').waitFor()
    await page.mouse.up()
    await page.clock.runFor(450)
    expect(await log(page)).toEqual(['start', 'end', 'click'])
  })

  it('completes an Enter hold after its start handler removes itself', async (t) => {
    let page = await openFixture(t)
    await page.locator('#changing').focus()
    await page.keyboard.down('Enter')
    await page.locator('#changing[data-updated]').waitFor()
    await page.waitForFunction(() => window.log.includes('long'))
    await page.keyboard.up('Enter')
    expect(await log(page)).toEqual(['start', 'long', 'cancel'])
  })

  it('reports a mouse press as it activates, then ends it on release', async (t) => {
    let page = await openFixture(t)
    await moveTo(page, '#plain')
    await page.mouse.down()
    expect(await log(page)).toEqual(['start', 'click'])
    await page.mouse.up()
    expect(await log(page)).toEqual(['start', 'click', 'end'])
  })

  it('calls onLongPress after holding the mouse button and prevents the release click', async (t) => {
    let page = await openFixture(t)
    await moveTo(page, '#long')
    await page.mouse.down()
    expect(await log(page)).toEqual(['start'])
    await page.waitForFunction(() => window.log.includes('long'))
    await page.mouse.up()
    expect(await log(page)).toEqual(['start', 'long', 'cancel'])

    // The next press is a normal one.
    await page.mouse.down()
    await page.mouse.up()
    expect(await log(page)).toEqual(['start', 'long', 'cancel', 'start', 'end', 'click'])
  })

  it('activates on click without calling onLongPress when the mouse is released early', async (t) => {
    let page = await openFixture(t)
    await page.clock.install({ time: '2026-01-01' })
    await page.clock.pauseAt('2026-01-02')
    await moveTo(page, '#long')
    await page.mouse.down()
    await page.mouse.up()
    await page.clock.runFor(450)
    expect(await log(page)).toEqual(['start', 'end', 'click'])
  })

  it('cancels the hold when the mouse leaves the button before release', async (t) => {
    let page = await openFixture(t)
    await page.clock.install({ time: '2026-01-01' })
    await page.clock.pauseAt('2026-01-02')
    await moveTo(page, '#long')
    await page.mouse.down()
    await page.mouse.move(400, 400)
    expect(await log(page)).toEqual(['start', 'cancel'])
    await page.clock.runFor(450)
    await page.mouse.up()
    expect(await log(page)).toEqual(['start', 'cancel'])
  })

  it('cancels a pointer press on Escape and keeps its release from activating', async (t) => {
    let page = await openFixture(t)
    await moveTo(page, '#long')
    await page.mouse.down()
    await page.keyboard.press('Escape')
    expect(await log(page)).toEqual(['start', 'cancel'])
    await page.mouse.up()
    expect(await log(page)).toEqual(['start', 'cancel'])
  })

  it('reports Enter and Space presses and keeps their activation native', async (t) => {
    let page = await openFixture(t)
    await page.locator('#plain').focus()
    await page.keyboard.press('Enter')
    expect((await log(page)).sort()).toEqual(['click', 'end', 'start'])
    await page.keyboard.press(' ')
    expect((await log(page)).sort()).toEqual(['click', 'click', 'end', 'end', 'start', 'start'])
  })

  it('keeps native Enter activation on keydown for a host without a long press', async (t) => {
    let page = await openFixture(t)
    await page.locator('#plain').focus()
    await page.keyboard.down('Enter')
    expect(await log(page)).toContain('click')
    await page.keyboard.up('Enter')
    expect((await log(page)).filter((entry) => entry === 'click')).toEqual(['click'])
  })

  it('cancels a Space press on Escape without activating', async (t) => {
    let page = await openFixture(t)
    await page.locator('#long').focus()
    await page.keyboard.down(' ')
    await page.keyboard.press('Escape')
    await page.keyboard.up(' ')
    expect(await log(page)).toEqual(['start', 'cancel'])
  })

  it('activates a quick Enter press once, on release', async (t) => {
    let page = await openFixture(t)
    await page.locator('#long').focus()
    await page.keyboard.down('Enter')
    expect(await log(page)).toEqual(['start'])
    await page.keyboard.up('Enter')
    expect(await log(page)).toEqual(['start', 'end', 'click'])
  })

  it('retains browser user activation for Enter release clicks with onLongPress', async (t) => {
    let page = await openFixture(t)
    await page.clock.install({ time: '2026-01-01' })
    await page.clock.pauseAt('2026-01-02')
    await page.locator('#gated').focus()
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    await page.keyboard.down('Enter')
    await page.clock.runFor(1900)
    await page.keyboard.up('Enter')
    expect(await log(page)).toEqual(['start', 'end', 'active:true', 'start', 'end', 'active:true'])
  })

  it('calls onLongPress for a held Enter key without clicking on release', async (t) => {
    let page = await openFixture(t)
    await page.locator('#long').focus()
    await page.keyboard.down('Enter')
    await page.waitForFunction(() => window.log.includes('long'))
    await page.keyboard.up('Enter')
    expect(await log(page)).toEqual(['start', 'long', 'cancel'])
  })

  it('does not activate on the auto-repeat of a held Enter press', async (t) => {
    let page = await openFixture(t)
    await page.locator('#long').focus()
    for (let i = 0; i < 4; i++) await page.keyboard.down('Enter')
    await page.waitForFunction(() => window.log.includes('long'))
    await page.keyboard.up('Enter')
    expect(await log(page)).toEqual(['start', 'long', 'cancel'])
  })

  it('does not activate an Enter press that Escape cancelled', async (t) => {
    let page = await openFixture(t)
    await page.locator('#long').focus()
    await page.keyboard.down('Enter')
    await page.keyboard.press('Escape')
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    expect(await log(page)).toEqual(['start', 'cancel'])
  })

  it('does not activate an Enter press whose host lost focus', async (t) => {
    let page = await openFixture(t)
    await page.locator('#long').focus()
    await page.keyboard.down('Enter')
    await page.locator('#plain').focus()
    await page.keyboard.up('Enter')
    expect(await log(page)).toEqual(['start', 'cancel'])
  })

  it('submits the form once, from the pressed submit button, when Enter is released', async (t) => {
    let page = await openFixture(t)
    await page.locator('#submit').focus()
    await page.keyboard.down('Enter')
    await page.keyboard.down('Enter')
    expect(await log(page)).toEqual([])
    await page.keyboard.up('Enter')
    expect(await log(page)).toEqual(['submit:save'])
  })

  it('does not submit a long Enter press', async (t) => {
    let page = await openFixture(t)
    await page.locator('#submit').focus()
    await page.keyboard.down('Enter')
    await page.waitForFunction(() => window.log.includes('long'))
    await page.keyboard.up('Enter')
    expect(await log(page)).toEqual(['long'])
  })

  it('follows a link once when Enter is released', async (t) => {
    let page = await openFixture(t)
    await page.locator('#link').focus()
    await page.keyboard.down('Enter')
    await page.keyboard.down('Enter')
    expect(await log(page)).toEqual(['start'])
    await page.keyboard.up('Enter')
    await page.waitForFunction(() => window.log.includes('hash'))
    expect((await log(page)).sort()).toEqual(['click', 'end', 'hash', 'start'])
    expect(page.url()).toMatch(/#linked$/)
  })

  it('does not follow a link on a long Enter press', async (t) => {
    let page = await openFixture(t)
    await page.locator('#link').focus()
    await page.keyboard.down('Enter')
    await page.waitForFunction(() => window.log.includes('long'))
    await page.keyboard.up('Enter')
    expect(await log(page)).toEqual(['start', 'long', 'cancel'])
    expect(page.url()).not.toContain('#')
  })

  it('reports a Space press on a link without clicking it', async (t) => {
    let page = await openFixture(t)
    await page.locator('#link').focus()
    await page.keyboard.press(' ')
    expect(await log(page)).toEqual(['start', 'end'])
  })

  it('still activates from an assistive technology click with no key press', async (t) => {
    let page = await openFixture(t)
    await page.locator('#long').evaluate((button: HTMLButtonElement) => button.click())
    expect(await log(page)).toEqual(['click'])
  })
})
