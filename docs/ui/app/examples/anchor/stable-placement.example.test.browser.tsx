import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import Example from './stable-placement.example.tsx'
import { element, key, mount, waitFor } from '../test-helpers.ts'

describe('Stable placement anchor example', () => {
  it('keeps the suggestion list above the input while filtering when preferStablePlacement is true', async (t) => {
    let result = await mount(t, <Example preferStablePlacement={true} />)
    result.container.style.marginTop = `${window.innerHeight - 160}px`

    let input = element(result.container, 'input') as HTMLInputElement
    await result.act(() => {
      input.focus()
      input.click()
    })

    let list = element(document.body, '[data-suggestions]')
    assert.equal(list.getAttribute('data-anchor-placement'), 'top-start')
    let initialTop = list.getBoundingClientRect().top

    await result.act(() => {
      input.value = 'Ky'
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })

    await waitFor(() => {
      let inputRect = input.getBoundingClientRect()
      let listRect = list.getBoundingClientRect()
      assert.equal(list.querySelectorAll('button').length, 1)
      assert.ok(listRect.top > initialTop)
      assert.ok(Math.abs(listRect.bottom + 6 - inputRect.top) < 2)
      assert.equal(list.getAttribute('data-anchor-placement'), 'top-start')
    })

    // Typing past zero matches and backspacing keeps the list above the input.
    await result.act(() => {
      input.value = 'Kyx'
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    assert.ok(list.textContent?.includes('No matching cities'))

    await result.act(() => {
      input.value = 'Ky'
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })

    await waitFor(() => {
      assert.equal(list.querySelectorAll('button').length, 1)
      assert.equal(list.getAttribute('data-anchor-placement'), 'top-start')
    })

    // Pressing the list container itself (such as its scrollbar) keeps the input focused and open.
    let pointerDown = new PointerEvent('pointerdown', { bubbles: true, cancelable: true })
    list.dispatchEvent(pointerDown)
    assert.equal(pointerDown.defaultPrevented, true)

    await result.act(() => key(input, 'Escape'))
    assert.equal(document.body.querySelector('[data-suggestions]'), null)
  })

  it('flips back below the input while filtering when preferStablePlacement is false', async (t) => {
    let result = await mount(t, <Example preferStablePlacement={false} />)
    result.container.style.marginTop = `${window.innerHeight - 160}px`

    let input = element(result.container, 'input') as HTMLInputElement
    await result.act(() => {
      input.focus()
      input.click()
    })

    let list = element(document.body, '[data-suggestions]')
    assert.equal(list.getAttribute('data-anchor-placement'), 'top-start')

    await result.act(() => {
      input.value = 'Ky'
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })

    await waitFor(() => {
      let inputRect = input.getBoundingClientRect()
      let listRect = list.getBoundingClientRect()
      assert.equal(list.getAttribute('data-anchor-placement'), 'bottom-start')
      assert.ok(Math.abs(listRect.top - (inputRect.bottom + 6)) < 2)
    })
  })
})
