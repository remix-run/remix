import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import Example from './hold.example.tsx'
import { button, element, mount } from '../test-helpers.ts'

function pointer(target: HTMLElement, type: 'pointerdown' | 'pointerup') {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      isPrimary: true,
      pointerType: 'mouse',
    }),
  )
}

describe('Press hold example', () => {
  it('deletes the item after holding the button and restores it with Undo', async (t) => {
    let timers = t.useFakeTimers()
    let result = await mount(t, <Example />)
    let preview = element(result.container, 'div')
    let before = preview.getBoundingClientRect()

    await result.act(() => pointer(button(result.container, 'Hold to delete'), 'pointerdown'))
    await result.act(() => timers.advanceAsync(800))
    assert.ok(result.container.textContent?.includes('Deleted'))
    let after = preview.getBoundingClientRect()
    assert.equal(after.height, before.height)
    assert.equal(after.width, before.width)

    await result.act(() => button(result.container, 'Undo').click())
    assert.ok(button(result.container, 'Hold to delete'))
  })

  it('keeps the item when the delete button is released before the hold completes', async (t) => {
    let timers = t.useFakeTimers()
    let result = await mount(t, <Example />)
    let hold = button(result.container, 'Hold to delete')

    await result.act(() => pointer(hold, 'pointerdown'))
    await result.act(() => pointer(hold, 'pointerup'))
    await timers.advanceAsync(900)
    assert.equal(element(result.container, 'button').textContent?.trim(), 'Hold to delete')
  })
  it('deletes on a click only after the user confirms', async (t) => {
    let result = await mount(t, <Example />)
    let confirm = t.mock.method(window, 'confirm', () => false)
    await result.act(() => button(result.container, 'Hold to delete').click())
    assert.equal(confirm.mock.calls.length, 1)
    assert.ok(button(result.container, 'Hold to delete'))
    confirm.mock.restore()
    t.mock.method(window, 'confirm', () => true)
    await result.act(() => button(result.container, 'Hold to delete').click())
    assert.ok(result.container.textContent?.includes('Deleted'))
  })
})
