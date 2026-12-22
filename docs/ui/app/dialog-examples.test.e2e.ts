import * as assert from 'remix/assert'
import { createTestServer } from 'remix/node-fetch-server/test'
import { after, before, describe, it, type TestContext } from 'remix/test'
import { router } from './router.ts'

describe('Dialog docs interactions', () => {
  let server: Awaited<ReturnType<typeof createTestServer>>
  let previousNodeEnv: string | undefined

  before(async () => {
    previousNodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = 'development'
    server = await createTestServer(router.fetch)
  })

  after(async () => {
    await server.close()
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previousNodeEnv
  })

  async function openDocs(t: TestContext) {
    let page = await t.serve({ baseUrl: server.baseUrl, async close() {} })
    await page.goto('/patterns/dialog/')
    await page.locator('html[data-test-hydrated]').waitFor({ state: 'attached' })
    return page
  }

  it('stacks portaled Select, Combobox, Menu submenu, and nested Popover inside a dialog', async (t) => {
    let page = await openDocs(t)
    let opener = page.locator('#stacking-example').getByRole('button', { name: 'Open dialog' })
    await opener.click()
    let dialog = page.getByRole('dialog', { name: 'Dialog with other patterns', exact: true })

    // Select: Escape and outside click dismiss the listbox before the dialog.
    let selectTrigger = dialog.getByRole('button', { name: 'Select', exact: true })
    await selectTrigger.press('ArrowDown')
    let selectList = page.getByRole('listbox', { name: 'Select', exact: true })
    await selectList.waitFor({ state: 'visible' })
    assert.equal(await selectList.evaluate((node) => node === document.activeElement), true)
    await selectList.press('Escape')
    await selectList.waitFor({ state: 'hidden' })
    assert.equal(await dialog.isVisible(), true)
    assert.equal(await selectTrigger.evaluate((node) => node === document.activeElement), true)
    await selectTrigger.click()
    await selectList.waitFor({ state: 'visible' })
    await page.mouse.click(8, 100)
    await selectList.waitFor({ state: 'hidden' })
    assert.equal(await dialog.isVisible(), true)
    assert.equal(await selectTrigger.evaluate((node) => node === document.activeElement), true)

    // Combobox: filtering and selecting keeps the dialog open.
    let combobox = dialog.getByRole('combobox', { name: 'Combobox', exact: true })
    await combobox.fill('Option B')
    let comboboxList = page.getByRole('listbox', { name: 'Combobox options', exact: true })
    await comboboxList.waitFor({ state: 'visible' })
    assert.equal(await comboboxList.getByRole('option').count(), 1)
    await combobox.press('ArrowDown')
    await combobox.press('Enter')
    await comboboxList.waitFor({ state: 'hidden' })
    assert.equal(await combobox.inputValue(), 'Option B')
    assert.equal(await combobox.evaluate((node) => node === document.activeElement), true)
    assert.equal(await dialog.isVisible(), true)

    // Menu submenu: selecting an item dismisses both menus and keeps the dialog open.
    let menuTrigger = dialog.getByRole('button', { name: 'Menu', exact: true })
    await menuTrigger.press('ArrowDown')
    let menu = page.getByRole('menu', { name: 'Menu', exact: true })
    await menu.waitFor({ state: 'visible' })
    await menu.press('ArrowDown')
    await menu.press('ArrowRight')
    let submenu = page.getByRole('menu', { name: 'Submenu', exact: true })
    await submenu.waitFor({ state: 'visible' })
    assert.equal(
      await submenu
        .getByRole('menuitem', { name: 'Action B', exact: true })
        .evaluate((node) => node === document.activeElement),
      true,
    )
    await submenu.getByRole('menuitem', { name: 'Action B', exact: true }).click()
    await menu.waitFor({ state: 'hidden' })
    await submenu.waitFor({ state: 'hidden' })
    assert.equal(await dialog.isVisible(), true)
    assert.equal(await menuTrigger.evaluate((node) => node === document.activeElement), true)

    // Popover with nested Select: Escape unwinds Select -> Popover -> Dialog in order.
    let popoverTrigger = dialog.getByRole('button', { name: 'Popover', exact: true })
    await popoverTrigger.click()
    let popover = page.getByRole('dialog', { name: 'Popover', exact: true })
    let nestedSelect = popover.getByRole('button', { name: 'Nested Select', exact: true })
    assert.equal(await nestedSelect.evaluate((node) => node === document.activeElement), true)
    await page.keyboard.press('ArrowDown')
    let nestedList = page.getByRole('listbox', { name: 'Nested Select', exact: true })
    await nestedList.waitFor({ state: 'visible' })
    await nestedList.press('Escape')
    await nestedList.waitFor({ state: 'hidden' })
    assert.equal(await popover.isVisible(), true)
    assert.equal(await nestedSelect.evaluate((node) => node === document.activeElement), true)
    await nestedSelect.press('Escape')
    await popover.waitFor({ state: 'hidden' })
    assert.equal(await dialog.isVisible(), true)
    assert.equal(await popoverTrigger.evaluate((node) => node === document.activeElement), true)
    await page.mouse.click(8, 100)
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await opener.evaluate((node) => node === document.activeElement), true)
  })

  it('keeps global notifications interactive above dialogs, nested dialogs, and across reopening', async (t) => {
    let page = await openDocs(t)
    let trigger = page
      .locator('#stacking-example')
      .getByRole('button', { name: 'Open dialog', includeHidden: true })
    await trigger.click()
    let dialog = page.getByRole('dialog', { name: 'Dialog with other patterns', exact: true })
    let publish = dialog.getByRole('button', { name: 'Toast', exact: true })
    let viewport = page.getByRole('region', { name: 'Notifications', exact: true })
    let dismiss = viewport.getByRole('button', {
      name: 'Dismiss notification',
      exact: true,
      includeHidden: true,
    })

    // Above the modal dialog: non-inert, topmost at its center, clickable without dismissing.
    await publish.click()
    await viewport.getByText('Action completed', { exact: true }).waitFor()
    await viewport.evaluate(async (node) => {
      await Promise.all(
        node.getAnimations({ subtree: true }).map((animation) => animation.finished),
      )
    })
    assert.equal(await viewport.evaluate((node) => node.closest('[inert]') === null), true)
    assert.equal(await trigger.evaluate((node) => Boolean(node.closest('[inert]'))), true)
    assert.equal(
      await viewport.evaluate((node) => {
        let rect = node.getBoundingClientRect()
        return node.contains(
          document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
        )
      }),
      true,
    )
    await dismiss.click()
    await viewport.getByText('Action completed', { exact: true }).waitFor({ state: 'hidden' })
    assert.equal(await dialog.isVisible(), true)

    // Above a nested dialog: F6 cycles between nested dialog and notifications; closing returns focus to parent.
    await publish.click()
    await viewport.getByText('Action completed', { exact: true }).waitFor()
    let nestedTrigger = dialog.getByRole('button', { name: 'Nested dialog', exact: true })
    await nestedTrigger.click()
    let nested = page.getByRole('dialog', { name: 'Nested dialog', exact: true })
    let nestedClose = nested.getByRole('button', { name: 'Close', exact: true })
    await nestedClose.press('F6')
    assert.equal(await viewport.evaluate((node) => node === document.activeElement), true)
    await page.keyboard.press('F6')
    assert.equal(await nestedClose.evaluate((node) => node === document.activeElement), true)
    await dismiss.click()
    await viewport.getByText('Action completed', { exact: true }).waitFor({ state: 'hidden' })
    assert.equal(await nested.isVisible(), true)
    await nestedClose.click()
    await nested.waitFor({ state: 'hidden' })
    assert.equal(await dialog.isVisible(), true)
    assert.equal(await nestedTrigger.evaluate((node) => node === document.activeElement), true)

    // Persists after closing and reopening the dialog, and Escape restores focus to the opener.
    await publish.click()
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    await viewport.getByText('Action completed', { exact: true }).waitFor()
    await trigger.click()
    await publish.press('F6')
    assert.equal(await viewport.evaluate((node) => node === document.activeElement), true)
    await dismiss.click()
    assert.equal(await dialog.isVisible(), true)
    await publish.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await trigger.evaluate((node) => node === document.activeElement), true)
  })

  it('supports preventing-dismissal, non-modal, and focus-trapping dialog modes', async (t) => {
    let page = await openDocs(t)

    let preventTrigger = page
      .locator('#preventing-dismissal-example')
      .getByRole('button', { name: 'Open dialog' })
    await preventTrigger.click()
    let preventDialog = page.getByRole('dialog', { name: 'Preventing dismissal', exact: true })
    await preventDialog.getByRole('button', { name: 'Close', exact: true }).press('Escape')
    assert.equal(await preventDialog.isVisible(), true)
    await page.mouse.click(8, 100)
    assert.equal(await preventDialog.isVisible(), true)
    await preventDialog.getByRole('button', { name: 'Close', exact: true }).click()
    await preventDialog.waitFor({ state: 'hidden' })
    assert.equal(await preventTrigger.evaluate((node) => node === document.activeElement), true)

    let nonModalSection = page.locator('#non-modal-example')
    await nonModalSection.getByRole('button', { name: 'Open dialog' }).click()
    let nonModal = page.getByRole('dialog', { name: 'Non-modal dialog', exact: true })
    await nonModalSection.getByRole('button', { name: 'Show code', exact: true }).click()
    assert.equal(await nonModal.isVisible(), true)
    await nonModal.getByRole('button', { name: 'Close', exact: true }).click()
    await nonModal.waitFor({ state: 'hidden' })

    await page.locator('#trap-focus-example').getByRole('button', { name: 'Open dialog' }).click()
    let trapped = page.getByRole('dialog', { name: 'Dialog with trapped focus', exact: true })
    let trappedClose = trapped.getByRole('button', { name: 'Close', exact: true })
    await trappedClose.press('Tab')
    assert.equal(await trapped.evaluate((node) => node.contains(document.activeElement)), true)
    await page.keyboard.press('Tab')
    assert.equal(await trapped.evaluate((node) => node.contains(document.activeElement)), true)
    await page.keyboard.press('Shift+Tab')
    assert.equal(await trapped.evaluate((node) => node.contains(document.activeElement)), true)
    assert.equal(
      await page
        .locator('#trap-focus-example .docs-demo-preview')
        .evaluate((node) => node.closest('[inert]') === null),
      true,
    )
    await trappedClose.click()
  })
})
