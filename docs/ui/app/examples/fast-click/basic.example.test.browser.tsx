import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import Example from './basic.example.tsx'
import { element, input, mount } from '../test-helpers.ts'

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

describe('Fast click example', () => {
  it('toggles the fast checkbox on mouse-down and the native checkbox on click', async (t) => {
    let result = await mount(t, <Example />)
    let native = input(result.container, 'label:last-child input')
    let fast = input(result.container, 'label:first-child input')
    let label = element(result.container, 'label:first-child')
    let changes = 0
    fast.addEventListener('change', () => changes++)

    await result.act(() => pointer(native, 'pointerdown'))
    assert.equal(native.checked, false)
    await result.act(() => {
      pointer(native, 'pointerup')
      native.click()
    })
    assert.equal(native.checked, true)

    await result.act(() => pointer(label, 'pointerdown'))
    assert.equal(fast.checked, true)
    await result.act(() => {
      pointer(label, 'pointerup')
      label.click()
    })
    assert.equal(fast.checked, true)
    assert.equal(changes, 1)
  })

  it('keeps ordinary clicks working without a preceding pointer press', async (t) => {
    let result = await mount(t, <Example />)
    let fast = input(result.container, 'label:first-child input')
    await result.act(() => fast.click())
    assert.equal(fast.checked, true)
  })
})
