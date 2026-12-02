import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import Example from './custom-host.example.tsx'
import { element, mount } from '../test-helpers.ts'

describe('Button custom host example', () => {
  it('adds button semantics and keyboard activation to a block-level host', async (t) => {
    let timers = t.useFakeTimers()
    let result = await mount(t, <Example />)
    let control = element(result.container, '[role="button"]')

    assert.equal(control.tagName, 'DIV')
    assert.equal(control.tabIndex, 0)
    assert.equal(element(control, 'h3').textContent?.trim(), 'Create release draft')

    await result.act(() => {
      control.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }),
      )
      control.dispatchEvent(
        new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true }),
      )
    })

    assert.equal(element(control, 'h3').textContent?.trim(), 'Draft created')

    await result.act(() => timers.advance(1500))
    assert.equal(element(control, 'h3').textContent?.trim(), 'Create release draft')
  })
})
