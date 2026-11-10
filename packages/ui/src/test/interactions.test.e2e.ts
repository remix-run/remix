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

// Presses a control and checks it activated `name` once: on the press when `onPress`, otherwise
// only once the mouse is released.
async function expectActivation(
  page: Page,
  section: Locator,
  target: Locator,
  name: string,
  onPress: boolean,
) {
  let before = await activations(section)
  await pressDown(page, target)
  if (onPress)
    await section
      .getByLabel('Activations')
      .filter({ hasText: `${name}:1` })
      .waitFor()
  let pressed = (await activations(section)).filter((entry) => !before.includes(entry))
  expect(pressed.filter((entry) => entry.startsWith(`${name}:`))).toEqual(
    onPress ? [`${name}:1`] : [],
  )
  await release(page)
  await section
    .getByLabel('Activations')
    .filter({ hasText: `${name}:1` })
    .waitFor()
  let released = (await activations(section)).filter((entry) => entry.startsWith(`${name}:`))
  expect(released).toEqual([`${name}:1`])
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
      await expectActivation(page, section, target, name, false)
    }
  })

  it('activates press() controls on press, exactly once', async (t) => {
    let page = await openDemo(t)
    let section = page.locator('#pressed')

    for (let [target, name] of controls(section)) {
      await expectActivation(page, section, target, name, true)
    }
  })

  it('activates feedback-only press() controls on release, with press feedback', async (t) => {
    let page = await openDemo(t)

    for (let id of ['default', 'pressed']) {
      let section = page.locator(`#${id}`)
      let target = section.getByRole('button', { name: 'Feedback only' })
      await pressDown(page, target)
      expect(await section.getByRole('button', { name: 'Pressed' }).count()).toBe(1)
      expect(await activations(section)).toEqual([])
      await release(page)
      expect(await activations(section)).toEqual(['feedback:1'])
    }
  })

  it('lists a listbox option on release by default and on press with press()', async (t) => {
    let page = await openDemo(t)

    for (let [id, onPress] of [
      ['default', false],
      ['pressed', true],
    ] as const) {
      let section = page.locator(`#${id}`)
      let option = section.getByRole('listbox', { name: 'Listbox' }).getByRole('option', {
        name: 'Remix',
      })
      await expectActivation(page, section, option, 'listbox', onPress)
    }
  })

  it('opens select on press, then commits an option on release or on press', async (t) => {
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

      await expectActivation(
        page,
        section,
        openPopup(page).getByRole('option', { name: 'React', exact: true }),
        'select',
        onPress,
      )
    }
  })

  it('opens menu on press, then commits an item on release or on press', async (t) => {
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

      await expectActivation(
        page,
        section,
        openPopup(page).getByRole('menuitemcheckbox', { name: 'Word wrap' }),
        'menu-wrap',
        onPress,
      )
    }
  })

  it('opens a submenu on release by default and on press with press()', async (t) => {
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
      await page.clock.install()
      await page.clock.pauseAt(Date.now() + 1000)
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
    }
  })

  it('commits a combobox option on release or on press', async (t) => {
    let page = await openDemo(t)

    for (let [id, onPress] of [
      ['default', false],
      ['pressed', true],
    ] as const) {
      let section = page.locator(`#${id}`)
      await section.getByRole('combobox', { name: 'Framework' }).fill('rea')

      await expectActivation(
        page,
        section,
        openPopup(page).getByRole('option', { name: 'React', exact: true }),
        'combobox',
        onPress,
      )
    }
  })

  it('opens a popover and a dialog on release, or on press with press()', async (t) => {
    let page = await openDemo(t)

    for (let [id, onPress] of [
      ['default', false],
      ['pressed', true],
    ] as const) {
      let section = page.locator(`#${id}`)
      await expectActivation(
        page,
        section,
        section.getByRole('button', { name: 'Popover' }),
        'popover',
        onPress,
      )
      expect(await openPopup(page).getByRole('button', { name: 'Close popover' }).isVisible()).toBe(
        true,
      )
      await page.keyboard.press('Escape')

      await expectActivation(
        page,
        section,
        section.getByRole('button', { name: 'Dialog' }),
        'dialog',
        onPress,
      )
      await expectActivation(
        page,
        section,
        page.getByRole('button', { name: 'Discard' }),
        'confirm',
        onPress,
      )
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
    }
  })
})
