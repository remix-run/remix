import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import Example from './basic.example.tsx'
import { button, mount } from '../test-helpers.ts'

describe('Button basic example', () => {
  it('stays focusable while disabled during a save and ignores extra clicks', async (t) => {
    let timers = t.useFakeTimers()
    let result = await mount(t, <Example />)
    let save = button(result.container, 'Save changes')

    save.focus()
    assert.equal(document.activeElement, save)
    assert.equal(save.hasAttribute('data-disabled'), false)

    await result.act(() => save.click())

    assert.equal(save.textContent?.trim(), 'Saving…')
    assert.equal(save.hasAttribute('disabled'), false)
    assert.equal(save.getAttribute('aria-disabled'), 'true')
    assert.equal(save.hasAttribute('data-disabled'), true)
    assert.equal(document.activeElement, save)

    // Clicking while disabled does not restart the timer.
    await result.act(() => {
      timers.advance(600)
      save.click()
      timers.advance(600)
    })

    assert.equal(save.textContent?.trim(), 'Save changes')
    assert.equal(save.hasAttribute('data-disabled'), false)
    assert.equal(save.getAttribute('aria-disabled'), null)
  })
})
