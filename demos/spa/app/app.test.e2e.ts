import { fileURLToPath } from 'node:url'
import * as assert from 'remix/assert'
import { beforeAll, describe, it, type TestContext } from 'remix/test'
import { build, preview } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
// Matches the simulated latency in the route actions, which run in the browser.
const loaderDelay = 700

async function createViteTestServer() {
  let vite = await preview({
    root,
    logLevel: 'silent',
    server: {
      host: '127.0.0.1',
      port: 0,
    },
  })

  let address = vite.httpServer?.address()
  if (address == null || typeof address === 'string') {
    await vite.close()
    throw new Error('Vite did not bind to a TCP port')
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    async close() {
      await vite.close()
    },
  }
}

async function openSpaPage(t: TestContext) {
  let page = await t.serve(await createViteTestServer())
  // Installing a clock alone keeps it ticking, which can expire pending UI on a busy runner.
  await page.clock.install({ time: 0 })
  await page.clock.pauseAt(60_000)
  return page
}

describe('SPA (production)', () => {
  beforeAll(async () => {
    await build({ root, logLevel: 'silent' })
  })

  it('loads a client route directly through the Vite history fallback', async (t) => {
    let page = await openSpaPage(t)

    await page.goto('/about')
    await page.getByRole('status').waitFor()
    await page.clock.runFor(loaderDelay)
    await page.getByRole('heading', { name: 'URLs in, rendered UI out' }).waitFor()

    assert.equal(new URL(page.url()).pathname, '/about')
    assert.equal(
      await page.getByRole('link', { name: 'About' }).getAttribute('aria-current'),
      'page',
    )
  })

  it('navigates between routes and cancels a superseded load', async (t) => {
    let page = await openSpaPage(t)

    await page.goto('/')
    await page.clock.runFor(loaderDelay)
    await page.getByRole('heading', { name: 'A client-only Remix app' }).waitFor()

    void page.getByRole('link', { name: 'About' }).click()
    await page.getByRole('status').waitFor()
    await page.getByRole('link', { name: 'Home' }).click()
    await page.clock.runFor(loaderDelay)
    await page.getByRole('heading', { name: 'A client-only Remix app' }).waitFor()

    assert.equal(new URL(page.url()).pathname, '/')
    assert.equal(await page.getByRole('heading', { name: 'URLs in, rendered UI out' }).count(), 0)
  })

  it('pushes new form destinations and replaces submissions to the active URL', async (t) => {
    let page = await openSpaPage(t)

    await page.goto('/')
    await page.clock.runFor(loaderDelay)
    await page.getByRole('heading', { name: 'A client-only Remix app' }).waitFor()

    await page.getByLabel('What should we call you?').fill('Ada')
    await page.getByRole('button', { name: 'Submit' }).click()
    await page.getByRole('status').waitFor()
    await page.clock.runFor(loaderDelay)
    await page.getByRole('heading', { name: 'Hello, Ada!' }).waitFor()
    assert.equal(new URL(page.url()).pathname, '/greet')

    await page.getByLabel('Try another name').fill('Grace')
    await page.getByRole('button', { name: 'Submit again' }).click()
    let pendingButton = page.getByRole('button', { name: 'Submitting…' })
    await pendingButton.waitFor()
    assert.equal(await pendingButton.getAttribute('disabled'), '')
    assert.equal(await page.getByRole('status').count(), 0)
    assert.equal(await page.getByRole('heading', { name: 'Hello, Ada!' }).count(), 1)
    await page.clock.runFor(loaderDelay)
    await page.getByRole('heading', { name: 'Hello, Grace!' }).waitFor()
    let readyButton = page.getByRole('button', { name: 'Submit again' })
    await readyButton.waitFor()
    assert.equal(await readyButton.getAttribute('disabled'), null)

    await page.goBack()
    await page.getByRole('status').waitFor()
    await page.clock.runFor(loaderDelay)
    await page.getByRole('heading', { name: 'A client-only Remix app' }).waitFor()
    assert.equal(new URL(page.url()).pathname, '/')
  })
})
