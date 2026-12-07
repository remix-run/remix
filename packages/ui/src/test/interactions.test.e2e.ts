import * as path from 'node:path'
import { createAssetServer } from '@remix-run/assets'
import { createTestServer } from '@remix-run/node-fetch-server/test'
import { expect } from '@remix-run/assert'
import { describe, it, type TestContext } from '@remix-run/test'
import type { Locator, Page } from 'playwright'

async function openDemo(t: TestContext) {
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
    path.join(import.meta.dirname, 'interactions.fixture.tsx'),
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
  await page.locator('#pressed').waitFor()
  return page
}

async function activations(section: Locator) {
  let text = await section.getByLabel('Activations').innerText()
  return text === 'none' ? [] : text.split(' ')
}

async function pressDown(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded()
  let box = await target.boundingBox()
  if (!box) throw new Error('Missing geometry')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
}

async function release(page: Page) {
  await page.mouse.up()
}

// The visible popup surface; closed surfaces in the other section stay in the DOM, hidden.
function openPopup(page: Page) {
  return page.locator('[data-popover][data-open]').last()
}

function controls(section: Locator) {
  return [
    [section.getByRole('tab', { name: 'Activity' }), 'tab'],
    [section.getByRole('button', { name: 'Billing' }), 'accordion'],
    [section.getByRole('switch', { name: 'Notifications' }), 'switch'],
    [section.getByRole('switch', { name: 'Desktop alerts' }), 'toggle'],
    [section.getByText('Newsletter', { exact: true }), 'form-label'],
    [section.getByText('Native checkbox'), 'checkbox'],
    [section.getByText('Small'), 'radio-s'],
    [section.getByText('Large'), 'radio-l'],
    [section.getByRole('button', { name: 'Submit' }), 'submit'],
    [section.getByRole('button', { name: 'Reset' }), 'reset'],
  ] as const
}

describe('interactions demo', () => {
  it('activates default controls on release, exactly once', async (t) => {
    let page = await openDemo(t)
    let section = page.locator('#default')

    for (let [target, name] of controls(section)) {
      {
        let activationTarget = target
        let before = await activations(section)
        await pressDown(page, activationTarget)
        let pressed = (await activations(section)).filter((entry) => !before.includes(entry))
        expect(pressed.filter((entry) => entry.startsWith(name + ':'))).toEqual([])
        await release(page)
        await section
          .getByLabel('Activations')
          .filter({ hasText: name + ':1' })
          .waitFor()
        let released = (await activations(section)).filter((entry) => entry.startsWith(name + ':'))
        expect(released).toEqual([name + ':1'])
      }
    }
  })

  it('activates fastClick() controls on press, exactly once', async (t) => {
    let page = await openDemo(t)
    let section = page.locator('#pressed')

    for (let [target, name] of controls(section)) {
      {
        let activationTarget = target
        let before = await activations(section)
        await pressDown(page, activationTarget)
        await section
          .getByLabel('Activations')
          .filter({ hasText: name + ':1' })
          .waitFor()
        let pressed = (await activations(section)).filter((entry) => !before.includes(entry))
        expect(pressed.filter((entry) => entry.startsWith(name + ':'))).toEqual([name + ':1'])
        await release(page)
        await section
          .getByLabel('Activations')
          .filter({ hasText: name + ':1' })
          .waitFor()
        let released = (await activations(section)).filter((entry) => entry.startsWith(name + ':'))
        expect(released).toEqual([name + ':1'])
      }
    }
  })

  it('activates feedback-only fastClick() controls on release, with press feedback', async (t) => {
    let page = await openDemo(t)

    for (let id of ['default', 'pressed']) {
      let section = page.locator(`#${id}`)
      let activationTarget = section.getByRole('button', { name: 'Feedback only' })
      await pressDown(page, activationTarget)
      expect(await section.getByRole('button', { name: 'Pressed' }).count()).toBe(1)
      expect(await activations(section)).toEqual([])
      await release(page)
      expect(await activations(section)).toEqual(['feedback:1'])
    }
  })

  it('selects a listbox option on release by default and on mouse down with fastClick()', async (t) => {
    let page = await openDemo(t)

    for (let [id, onPress] of [
      ['default', false],
      ['pressed', true],
    ] as const) {
      let section = page.locator(`#${id}`)
      let option = section.getByRole('listbox', { name: 'Listbox' }).getByRole('option', {
        name: 'Remix',
      })
      {
        let activationTarget = option
        let before = await activations(section)
        await pressDown(page, activationTarget)
        if (onPress)
          await section.getByLabel('Activations').filter({ hasText: 'listbox:1' }).waitFor()
        let pressed = (await activations(section)).filter((entry) => !before.includes(entry))
        expect(pressed.filter((entry) => entry.startsWith('listbox:'))).toEqual(
          onPress ? ['listbox:1'] : [],
        )
        await release(page)
        await section.getByLabel('Activations').filter({ hasText: 'listbox:1' }).waitFor()
        let released = (await activations(section)).filter((entry) => entry.startsWith('listbox:'))
        expect(released).toEqual(['listbox:1'])
      }
    }
  })

  it('opens select on mouse down and selects options early only when they use fastClick()', async (t) => {
    let page = await openDemo(t)

    for (let [id, onPress] of [
      ['default', false],
      ['pressed', true],
    ] as const) {
      let section = page.locator(`#${id}`)
      await pressDown(page, section.locator('button[aria-haspopup]', { hasText: 'Remix' }))
      await openPopup(page).getByRole('option', { name: 'React', exact: true }).waitFor()
      expect(
        await openPopup(page).getByRole('option', { name: 'React', exact: true }).isVisible(),
      ).toBe(true)
      await release(page)
      await openPopup(page).getByRole('option', { name: 'React', exact: true }).waitFor()
      expect(
        await openPopup(page).getByRole('option', { name: 'React', exact: true }).isVisible(),
      ).toBe(true)
      expect(await activations(section)).toEqual([])

      {
        let activationTarget = openPopup(page).getByRole('option', { name: 'React', exact: true })
        let before = await activations(section)
        await pressDown(page, activationTarget)
        if (onPress)
          await section.getByLabel('Activations').filter({ hasText: 'select:1' }).waitFor()
        let pressed = (await activations(section)).filter((entry) => !before.includes(entry))
        expect(pressed.filter((entry) => entry.startsWith('select:'))).toEqual(
          onPress ? ['select:1'] : [],
        )
        await release(page)
        await section.getByLabel('Activations').filter({ hasText: 'select:1' }).waitFor()
        let released = (await activations(section)).filter((entry) => entry.startsWith('select:'))
        expect(released).toEqual(['select:1'])
      }
    }
  })

  it('opens the menu on mouse down and activates items early only when they use fastClick()', async (t) => {
    let page = await openDemo(t)

    for (let [id, onPress] of [
      ['default', false],
      ['pressed', true],
    ] as const) {
      let section = page.locator(`#${id}`)
      await pressDown(page, section.getByRole('button', { name: 'View' }))
      await openPopup(page).getByRole('menuitemcheckbox', { name: 'Word wrap' }).waitFor()
      expect(
        await openPopup(page).getByRole('menuitemcheckbox', { name: 'Word wrap' }).isVisible(),
      ).toBe(true)
      await release(page)
      await openPopup(page).getByRole('menuitemcheckbox', { name: 'Word wrap' }).waitFor()
      expect(
        await openPopup(page).getByRole('menuitemcheckbox', { name: 'Word wrap' }).isVisible(),
      ).toBe(true)

      {
        let activationTarget = openPopup(page).getByRole('menuitemcheckbox', { name: 'Word wrap' })
        let before = await activations(section)
        await pressDown(page, activationTarget)
        if (onPress)
          await section.getByLabel('Activations').filter({ hasText: 'menu-wrap:1' }).waitFor()
        let pressed = (await activations(section)).filter((entry) => !before.includes(entry))
        expect(pressed.filter((entry) => entry.startsWith('menu-wrap:'))).toEqual(
          onPress ? ['menu-wrap:1'] : [],
        )
        await release(page)
        await section.getByLabel('Activations').filter({ hasText: 'menu-wrap:1' }).waitFor()
        let released = (await activations(section)).filter((entry) =>
          entry.startsWith('menu-wrap:'),
        )
        expect(released).toEqual(['menu-wrap:1'])
      }

      await page.getByRole('menu', { name: 'View', exact: true }).waitFor({ state: 'hidden' })
      await section.getByRole('button', { name: 'View' }).and(page.locator(':focus')).waitFor()
    }
  })

  it('opens a submenu on release by default and on press with fastClick()', async (t) => {
    let page = await openDemo(t)

    for (let [id, onPress] of [
      ['default', false],
      ['pressed', true],
    ] as const) {
      let section = page.locator(`#${id}`)
      await pressDown(page, section.getByRole('button', { name: 'View' }))
      await release(page)

      // Hovering a submenu trigger opens it after a delay, which would pass for press activation.
      // Freezing the page clock keeps that timer from firing, so only a press or click can open it.
      // Pause after the installed time so setup doesn't race the machine's clock.
      await page.clock.install({ time: '2026-01-01' })
      await page.clock.pauseAt('2026-01-02')
      let trigger = page.getByRole('menuitem', { name: 'Zoom', exact: true })
      let submenuItem = page.getByRole('menuitem', { name: 'Zoom in' })

      let box = await trigger.boundingBox()
      if (!box) throw new Error('Missing geometry')
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down()
      expect(await trigger.getAttribute('aria-expanded')).toBe(onPress ? 'true' : 'false')
      expect(await submenuItem.isVisible()).toBe(onPress)

      await page.mouse.up()
      expect(await trigger.getAttribute('aria-expanded')).toBe('true')
      expect(await submenuItem.isVisible()).toBe(true)
      await page.clock.resume()
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await page.getByRole('menu', { name: 'View', exact: true }).waitFor({ state: 'hidden' })
      await section.getByRole('button', { name: 'View' }).and(page.locator(':focus')).waitFor()
    }
  })

  it('selects combobox options on release by default and on mouse down with fastClick()', async (t) => {
    let page = await openDemo(t)

    for (let [id, onPress] of [
      ['default', false],
      ['pressed', true],
    ] as const) {
      let section = page.locator(`#${id}`)
      await section.getByRole('combobox', { name: 'Framework' }).fill('rea')

      {
        let activationTarget = openPopup(page).getByRole('option', { name: 'React', exact: true })
        let before = await activations(section)
        await pressDown(page, activationTarget)
        if (onPress)
          await section.getByLabel('Activations').filter({ hasText: 'combobox:1' }).waitFor()
        let pressed = (await activations(section)).filter((entry) => !before.includes(entry))
        expect(pressed.filter((entry) => entry.startsWith('combobox:'))).toEqual(
          onPress ? ['combobox:1'] : [],
        )
        await release(page)
        await section.getByLabel('Activations').filter({ hasText: 'combobox:1' }).waitFor()
        let released = (await activations(section)).filter((entry) => entry.startsWith('combobox:'))
        expect(released).toEqual(['combobox:1'])
      }
    }
  })

  it('opens a popover and a dialog on release, or on press with fastClick()', async (t) => {
    let page = await openDemo(t)

    for (let [id, onPress] of [
      ['default', false],
      ['pressed', true],
    ] as const) {
      let section = page.locator(`#${id}`)
      {
        let activationTarget = section.getByRole('button', { name: 'Popover' })
        let before = await activations(section)
        await pressDown(page, activationTarget)
        if (onPress)
          await section.getByLabel('Activations').filter({ hasText: 'popover:1' }).waitFor()
        let pressed = (await activations(section)).filter((entry) => !before.includes(entry))
        expect(pressed.filter((entry) => entry.startsWith('popover:'))).toEqual(
          onPress ? ['popover:1'] : [],
        )
        await release(page)
        await section.getByLabel('Activations').filter({ hasText: 'popover:1' }).waitFor()
        let released = (await activations(section)).filter((entry) => entry.startsWith('popover:'))
        expect(released).toEqual(['popover:1'])
      }
      expect(await openPopup(page).getByRole('button', { name: 'Close popover' }).isVisible()).toBe(
        true,
      )
      await page.keyboard.press('Escape')

      {
        let activationTarget = section.getByRole('button', { name: 'Dialog' })
        let before = await activations(section)
        await pressDown(page, activationTarget)
        if (onPress)
          await section.getByLabel('Activations').filter({ hasText: 'dialog:1' }).waitFor()
        let pressed = (await activations(section)).filter((entry) => !before.includes(entry))
        expect(pressed.filter((entry) => entry.startsWith('dialog:'))).toEqual(
          onPress ? ['dialog:1'] : [],
        )
        await release(page)
        await section.getByLabel('Activations').filter({ hasText: 'dialog:1' }).waitFor()
        let released = (await activations(section)).filter((entry) => entry.startsWith('dialog:'))
        expect(released).toEqual(['dialog:1'])
      }
      {
        let activationTarget = page.getByRole('button', { name: 'Discard' })
        let before = await activations(section)
        await pressDown(page, activationTarget)
        if (onPress)
          await section.getByLabel('Activations').filter({ hasText: 'confirm:1' }).waitFor()
        let pressed = (await activations(section)).filter((entry) => !before.includes(entry))
        expect(pressed.filter((entry) => entry.startsWith('confirm:'))).toEqual(
          onPress ? ['confirm:1'] : [],
        )
        await release(page)
        await section.getByLabel('Activations').filter({ hasText: 'confirm:1' }).waitFor()
        let released = (await activations(section)).filter((entry) => entry.startsWith('confirm:'))
        expect(released).toEqual(['confirm:1'])
      }
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
    }
  })
})
