import decamelize from 'decamelize'
import cx from 'clsx'
import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

describe('browser package imports and DOM environment', () => {
  it('resolves bare ESM package imports and cleans up DOM fixtures', (t) => {
    let span = document.createElement('span')
    span.dataset.testid = 'result'
    span.textContent = decamelize('dateOfBirth', { separator: ' ' })
    let { $, cleanup } = createFixture(span)
    t.after(cleanup)

    assert.equal($('[data-testid="result"]')?.textContent, 'date of birth')
  })

  it('resolves browser-oriented package exports for default imports', (t) => {
    let nav = document.createElement('nav')
    nav.ariaLabel = 'Mobile navigation'
    nav.className = cx('mobile-menu', {
      'mobile-menu--open': true,
      'mobile-menu--closed': false,
    })
    let { $, cleanup } = createFixture(nav)
    t.after(cleanup)

    assert.equal($('[aria-label="Mobile navigation"]')?.className, 'mobile-menu mobile-menu--open')
  })

  it('supports DOM and fetch APIs', async () => {
    let div = document.createElement('div')
    div.textContent = 'Hello'
    assert.equal(div.textContent, 'Hello')

    let response = await fetch('data:text/plain,hello')
    assert.equal(await response.text(), 'hello')
  })
})

function createFixture(element: Element): {
  $: (selector: string) => Element | null
  cleanup(): void
} {
  document.body.append(element)

  return {
    $(selector) {
      return element.matches(selector) ? element : element.querySelector(selector)
    },
    cleanup() {
      element.remove()
    },
  }
}
