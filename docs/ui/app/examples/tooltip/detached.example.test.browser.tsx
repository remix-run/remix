import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import Example from './detached.example.tsx'
import { button, mount, waitFor } from '../test-helpers.ts'

function hover(target: HTMLElement, type: 'pointerenter' | 'pointerleave') {
  target.dispatchEvent(new PointerEvent(type, { pointerType: 'mouse' }))
}

describe('Tooltip detached triggers example', () => {
  it('shares a single popup across detached triggers and swaps its payload', async (t) => {
    let result = await mount(t, <Example />)
    let left = button(result.container, 'Align left')
    let right = button(result.container, 'Align right')
    let popups = Array.from(
      document.body.querySelectorAll<HTMLElement>('[tabindex="-1"][data-state]'),
    )
    assert.equal(popups.length, 1)
    let [popup] = popups

    await result.act(() => hover(left, 'pointerenter'))
    await waitFor(() => assert.equal(popup.matches('[data-open]'), true))
    assert.equal(popup.textContent?.trim(), 'Align left')
    assert.equal(left.getAttribute('data-state'), 'open')
    assert.equal(right.getAttribute('data-state'), 'closed')

    await result.act(() => {
      hover(left, 'pointerleave')
      hover(right, 'pointerenter')
    })
    await waitFor(() => assert.equal(popup.textContent?.trim(), 'Align right'))
    assert.equal(popup.matches('[data-open]'), true)
    assert.equal(left.getAttribute('data-state'), 'closed')
    assert.equal(right.getAttribute('data-state'), 'open')
  })
})
