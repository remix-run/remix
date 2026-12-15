import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import type { TestContext } from 'remix/test'

import { closePagefindSearch, startPagefindSearch } from './public/pagefind-search.ts'

function createSearchFixture(t: TestContext) {
  if (!customElements.get('pagefind-modal')) {
    customElements.define('pagefind-modal', class extends HTMLElement {})
  }

  let fullTrigger = document.createElement('button')
  fullTrigger.id = 'docs-search-button'
  fullTrigger.setAttribute('aria-expanded', 'false')
  let compactTrigger = document.createElement('button')
  compactTrigger.id = 'docs-search-compact'
  compactTrigger.setAttribute('aria-expanded', 'false')
  let modal = document.createElement('pagefind-modal')
  let dialog = document.createElement('dialog')
  dialog.id = 'pagefind-dialog'
  modal.append(dialog)
  document.body.append(fullTrigger, compactTrigger, modal)

  let opening = Promise.withResolvers<void>()
  let closeModal = () => {
    dialog.removeAttribute('open')
    dialog.dispatchEvent(new Event('close'))
  }
  Reflect.set(modal, 'open', () => {
    dialog.setAttribute('open', '')
    opening.resolve()
  })
  Reflect.set(modal, 'close', closeModal)

  let stopSearch = startPagefindSearch()
  t.after(() => {
    stopSearch()
    fullTrigger.remove()
    compactTrigger.remove()
    modal.remove()
  })

  return {
    fullTrigger,
    compactTrigger,
    dialog,
    closeModal,
    resetOpening() {
      opening = Promise.withResolvers<void>()
      return opening.promise
    },
    get opened() {
      return opening.promise
    },
  }
}

describe('Pagefind search behavior', () => {
  it('opens search from either trigger and restores focus when the modal closes', async (t) => {
    let fixture = createSearchFixture(t)

    fixture.fullTrigger.click()
    await fixture.opened

    assert.equal(fixture.dialog.open, true)
    assert.equal(fixture.fullTrigger.getAttribute('aria-controls'), fixture.dialog.id)
    assert.equal(fixture.fullTrigger.getAttribute('aria-expanded'), 'true')
    fixture.closeModal()
    assert.equal(fixture.fullTrigger.getAttribute('aria-expanded'), 'false')
    assert.equal(document.activeElement, fixture.fullTrigger)

    let reopened = fixture.resetOpening()
    fixture.compactTrigger.click()
    await reopened

    assert.equal(fixture.dialog.open, true)
    assert.equal(fixture.compactTrigger.getAttribute('aria-expanded'), 'true')
    assert.equal(fixture.fullTrigger.getAttribute('aria-expanded'), 'false')
    closePagefindSearch()
    assert.equal(fixture.dialog.open, false)
    assert.equal(fixture.compactTrigger.getAttribute('aria-expanded'), 'false')
    assert.notEqual(document.activeElement, fixture.compactTrigger)
  })

  it('opens search on Cmd/Ctrl+K except when typing in an input', async (t) => {
    let fixture = createSearchFixture(t)
    let input = document.createElement('input')
    document.body.append(input)
    t.after(() => input.remove())

    input.focus()
    let ignored = new KeyboardEvent('keydown', { key: 'k', metaKey: true, cancelable: true })
    document.dispatchEvent(ignored)
    assert.equal(ignored.defaultPrevented, false)
    assert.equal(fixture.dialog.open, false)

    input.blur()
    let shortcut = new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, cancelable: true })
    document.dispatchEvent(shortcut)
    await fixture.opened

    assert.equal(shortcut.defaultPrevented, true)
    assert.equal(fixture.dialog.open, true)
    assert.equal(fixture.fullTrigger.getAttribute('aria-expanded'), 'true')
  })
})
