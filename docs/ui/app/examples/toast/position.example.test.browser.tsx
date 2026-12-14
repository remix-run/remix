import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import Example, { ToastRegion } from './position.example.tsx'
import { pointer, position } from '../animation/drag/drag-test-helpers.ts'
import { button, element, finishAnimations, mount, waitFor } from '../test-helpers.ts'

describe('Toast custom position example', () => {
  it('centers the stack at the top and expands older items downwards', async (t) => {
    let result = await mount(
      t,
      <>
        <Example />
        <ToastRegion />
      </>,
    )
    let trigger = button(result.container, 'Show top-center toast')
    trigger.focus()
    await result.act(() => trigger.click())
    let region = element(result.container, '[role="region"]')
    let older = element(region, '[data-toast]')
    await finishAnimations(region)
    let bounds = older.getBoundingClientRect()
    assert.ok(Math.abs(bounds.top - 16) < 1)
    assert.ok(Math.abs(bounds.left + bounds.width / 2 - innerWidth / 2) < 1)
    assert.equal(document.activeElement, trigger)

    await result.act(() => trigger.click())
    let newer = element(region, '[data-toast]')
    await result.act(() => region.focus())
    await finishAnimations(region)
    assert.ok(older.getBoundingClientRect().top > newer.getBoundingClientRect().bottom)

    await result.act(() => button(newer, 'Dismiss notification').click())
    await waitFor(() => assert.equal(newer.isConnected, false))
    assert.equal(older.isConnected, true)
  })

  it('resists a downward swipe and dismisses upwards from the dragged position', async (t) => {
    let result = await mount(
      t,
      <>
        <Example />
        <ToastRegion />
      </>,
    )
    await result.act(() => button(result.container, 'Show top-center toast').click())
    let card = element(result.container, '[data-toast]')
    await finishAnimations(card)
    pointer(card, 'pointerdown', 200, 150)
    pointer(card, 'pointermove', 200, 250)
    assert.equal(position(card).y, 10)
    await result.act(() => pointer(card, 'pointerup', 200, 250))
    await waitFor(() => assert.equal(position(card).y, 0))
    assert.equal(card.isConnected, true)
    pointer(card, 'pointerdown', 200, 150)
    pointer(card, 'pointermove', 200, 70)
    assert.equal(position(card).y, -80)
    let top = card.getBoundingClientRect().top
    await result.act(() => pointer(card, 'pointerup', 200, 70))
    for (let animation of card.getAnimations()) {
      animation.pause()
      animation.currentTime = 0
    }
    assert.ok(Math.abs(card.getBoundingClientRect().top - top) < 1)
    for (let animation of card.getAnimations()) animation.finish()
    await waitFor(() => assert.equal(card.isConnected, false))
  })
})
