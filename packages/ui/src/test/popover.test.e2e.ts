import * as path from 'node:path'
import { createAssetServer } from '@remix-run/assets'
import { createTestServer } from '@remix-run/node-fetch-server/test'
import { expect } from '@remix-run/assert'
import { describe, it, type TestContext } from '@remix-run/test'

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
  let entry = await assets.getScriptEntry(path.join(import.meta.dirname, 'popover.fixture.tsx'))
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
  await page.locator('#trigger').waitFor()
  return page
}

async function pressDown(page: Awaited<ReturnType<typeof openFixture>>, selector: string) {
  let box = await page.locator(selector).boundingBox()
  if (!box) throw new Error(`Missing geometry for ${selector}`)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
}

function isActive(page: Awaited<ReturnType<typeof openFixture>>, selector: string) {
  return page.locator(selector).evaluate((node) => node === document.activeElement)
}

function isOpen(page: Awaited<ReturnType<typeof openFixture>>) {
  return page.locator('[data-testid="popover"]').evaluate((node) => node.matches('[data-open]'))
}

describe('popover browser interactions', () => {
  it('keeps focus in the input after opening the popover on mouse down and releasing', async (t) => {
    let page = await openFixture(t)
    await pressDown(page, '#trigger')
    await page.locator('[data-testid="popover"][data-open]').waitFor()
    await page.locator('#field:focus').waitFor()
    expect(await isActive(page, '#field')).toBe(true)
    await page.mouse.up()
    expect(await isOpen(page)).toBe(true)
    expect(await isActive(page, '#field')).toBe(true)
  })

  it('closes on a second press of the trigger and restores focus to it', async (t) => {
    let page = await openFixture(t)
    await pressDown(page, '#trigger')
    await page.locator('[data-testid="popover"][data-open]').waitFor()
    await page.mouse.up()
    await pressDown(page, '#trigger')
    await page.locator('[data-testid="popover"][data-open]').waitFor({ state: 'hidden' })
    await page.mouse.up()
    expect(await isOpen(page)).toBe(false)
    expect(await isActive(page, '#trigger')).toBe(true)
  })

  it('closes on an outside click or Escape and returns focus to the trigger after Escape', async (t) => {
    let page = await openFixture(t)
    await pressDown(page, '#trigger')
    await page.locator('[data-testid="popover"][data-open]').waitFor()
    await page.mouse.up()
    await page.mouse.click(2, 2)
    await page.locator('[data-testid="popover"][data-open]').waitFor({ state: 'hidden' })

    await pressDown(page, '#trigger')
    await page.locator('[data-testid="popover"][data-open]').waitFor()
    await page.mouse.up()
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="popover"][data-open]').waitFor({ state: 'hidden' })
    await page.locator('#trigger:focus').waitFor()
  })

  it('keeps keyboard activation on the native click', async (t) => {
    let page = await openFixture(t)
    await page.locator('#trigger').focus()
    await page.keyboard.press('Enter')
    await page.locator('[data-testid="popover"][data-open]').waitFor()
    await page.locator('#field:focus').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="popover"][data-open]').waitFor({ state: 'hidden' })
    await page.locator('#trigger:focus').waitFor()
    await page.keyboard.down('Space')
    expect(await isOpen(page)).toBe(false)
    await page.keyboard.up('Space')
    await page.locator('[data-testid="popover"][data-open]').waitFor()
  })
})
