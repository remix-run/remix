import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import Example from './non-button.example.tsx'
import { element, mount } from '../test-helpers.ts'

describe('Button non-button element example', () => {
  it('adds button semantics and keyboard activation to a non-button element', async (t) => {
    let timers = t.useFakeTimers()
    let result = await mount(t, <Example />)
    let control = element(result.container, '[role="button"]')

    assert.equal(control.tagName, 'DIV')
    assert.equal(control.tabIndex, 0)
    assert.equal(control.lastElementChild?.textContent?.trim(), 'Copy')

    await result.act(() => {
      control.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }),
      )
      control.dispatchEvent(
        new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true }),
      )
    })

    assert.equal(control.lastElementChild?.textContent?.trim(), 'Copied')

    await result.act(() => timers.advance(1500))
    assert.equal(control.lastElementChild?.textContent?.trim(), 'Copy')
  })
})
