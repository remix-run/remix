import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import Example from './feedback.example.tsx'
import { button, mount } from '../test-helpers.ts'

function pointer(target: HTMLElement, type: 'pointerdown' | 'pointerup' | 'pointerleave') {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: type !== 'pointerleave',
      cancelable: true,
      button: 0,
      isPrimary: true,
      pointerType: 'mouse',
      pointerId: 1,
    }),
  )
}

describe('Press feedback example', () => {
  it('shows the same held feedback with native and early click timing', async (t) => {
    let result = await mount(t, <Example />)
    let native = button(result.container, 'Native click')
    let early = button(result.container, 'With press()')
    let counts = () =>
      [...result.container.querySelectorAll('[aria-live]')].map((node) => node.textContent)

    await result.act(() => pointer(native, 'pointerdown'))
    assert.equal(native.hasAttribute('data-holding'), true)
    assert.deepEqual(counts(), ['0 clicks', '0 clicks'])
    await result.act(() => {
      pointer(native, 'pointerup')
      native.click()
    })
    assert.equal(native.hasAttribute('data-holding'), false)
    assert.deepEqual(counts(), ['1 click', '0 clicks'])

    await result.act(() => pointer(early, 'pointerdown'))
    assert.equal(early.hasAttribute('data-holding'), true)
    assert.deepEqual(counts(), ['1 click', '1 click'])
    await result.act(() => {
      pointer(early, 'pointerup')
      early.click()
    })
    assert.equal(early.hasAttribute('data-holding'), false)
    assert.deepEqual(counts(), ['1 click', '1 click'])
  })

  it('clears pressed feedback on drag-away and keyboard release', async (t) => {
    let result = await mount(t, <Example />)
    let native = button(result.container, 'Native click')
    await result.act(() => pointer(native, 'pointerdown'))
    assert.equal(native.hasAttribute('data-holding'), true)
    await result.act(() => pointer(native, 'pointerleave'))
    assert.equal(native.hasAttribute('data-holding'), false)
    await result.act(() => pointer(native, 'pointerup'))
    await result.act(() =>
      native.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }),
      ),
    )
    assert.equal(native.hasAttribute('data-holding'), true)
    await result.act(() =>
      native.dispatchEvent(
        new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true }),
      ),
    )
    assert.equal(native.hasAttribute('data-holding'), false)
  })
})
